//! THE wire protocol: OpenAI chat completions (LiteLLM, vLLM, OpenAI, and
//! Anthropic's OpenAI-compat endpoint). Translates the app's internal
//! `ContentBlock`s to the OpenAI request format and parses the SSE stream
//! into `StreamEvent`s. Providers differ only by base URL and API key.

use std::collections::HashMap;

use futures_util::StreamExt;
use serde_json::{json, Value};
use tauri::ipc::Channel;
use tokio::sync::Notify;

use crate::chat::{ChatError, ChatMessage, ContentBlock, StreamEvent, ToolDef};

/// Convert the conversation to OpenAI messages.
///
/// - `tool_use` blocks become the assistant message's `tool_calls`.
/// - `tool_result` blocks become `role: "tool"` messages (they must directly
///   follow the assistant message that issued the calls, which matches how
///   the frontend builds history: assistant turn, then a user turn holding
///   only tool_results).
/// - `thinking` / `redacted_thinking` blocks are not round-tripped — OpenAI
///   endpoints reject unknown fields, and reasoning content is never required
///   to be echoed back.
pub fn build_messages(system: Option<&str>, messages: &[ChatMessage]) -> Vec<Value> {
    let mut out = Vec::new();
    if let Some(system) = system.map(str::trim).filter(|s| !s.is_empty()) {
        out.push(json!({ "role": "system", "content": system }));
    }

    for m in messages {
        match m.role.as_str() {
            "assistant" => {
                let mut text = String::new();
                let mut tool_calls = Vec::new();
                for block in &m.content {
                    match block {
                        ContentBlock::Text { text: t } => text.push_str(t),
                        ContentBlock::ToolUse { id, name, input } => {
                            tool_calls.push(json!({
                                "id": id,
                                "type": "function",
                                "function": {
                                    "name": name,
                                    "arguments": input.to_string(),
                                },
                            }));
                        }
                        _ => {}
                    }
                }
                if text.is_empty() && tool_calls.is_empty() {
                    continue;
                }
                let mut msg = json!({
                    "role": "assistant",
                    "content": if text.is_empty() { Value::Null } else { Value::String(text) },
                });
                if !tool_calls.is_empty() {
                    msg["tool_calls"] = Value::Array(tool_calls);
                }
                out.push(msg);
            }
            "user" => {
                // Tool results first: they must immediately follow the
                // assistant tool_calls message.
                for block in &m.content {
                    if let ContentBlock::ToolResult {
                        tool_use_id,
                        content,
                        ..
                    } = block
                    {
                        out.push(json!({
                            "role": "tool",
                            "tool_call_id": tool_use_id,
                            "content": content,
                        }));
                    }
                }
                let text: String = m
                    .content
                    .iter()
                    .filter_map(|b| match b {
                        ContentBlock::Text { text } => Some(text.as_str()),
                        _ => None,
                    })
                    .collect::<Vec<_>>()
                    .join("\n\n");
                let images: Vec<Value> = m
                    .content
                    .iter()
                    .filter_map(|b| match b {
                        ContentBlock::Image { source } => Some(json!({
                            "type": "image_url",
                            "image_url": {
                                "url": format!(
                                    "data:{};base64,{}",
                                    source.media_type, source.data
                                ),
                            },
                        })),
                        _ => None,
                    })
                    .collect();
                if !images.is_empty() {
                    // Multimodal: content must be a parts array.
                    let mut parts = Vec::new();
                    if !text.is_empty() {
                        parts.push(json!({ "type": "text", "text": text }));
                    }
                    parts.extend(images);
                    out.push(json!({ "role": "user", "content": parts }));
                } else if !text.is_empty() {
                    out.push(json!({ "role": "user", "content": text }));
                }
            }
            _ => {}
        }
    }
    out
}

pub fn build_tools(tools: &[ToolDef]) -> Vec<Value> {
    tools
        .iter()
        .map(|t| {
            json!({
                "type": "function",
                "function": {
                    "name": t.name,
                    "description": t.description,
                    "parameters": t.input_schema,
                },
            })
        })
        .collect()
}

/// Streaming parser state for one chat-completions response.
#[derive(Default)]
pub struct SseState {
    /// OpenAI tool_call index → tool call id (ids only arrive on the first
    /// chunk of each call; argument deltas reference the index).
    tool_ids: HashMap<i64, String>,
    /// Tool ids that have started but not yet been stopped.
    open_tools: Vec<String>,
    thinking_open: bool,
    pub stop_reason: Option<String>,
}

impl SseState {
    fn close_thinking(&mut self, sink: &mut dyn FnMut(StreamEvent)) {
        if self.thinking_open {
            self.thinking_open = false;
            sink(StreamEvent::ThinkingStop { index: 0 });
        }
    }

    fn close_tools(&mut self, sink: &mut dyn FnMut(StreamEvent)) {
        for id in self.open_tools.drain(..) {
            sink(StreamEvent::ToolUseStop { id });
        }
    }
}

/// Map OpenAI finish reasons onto the Anthropic vocabulary the frontend
/// already understands.
fn map_finish_reason(reason: &str) -> String {
    match reason {
        "tool_calls" | "function_call" => "tool_use".to_string(),
        "stop" => "end_turn".to_string(),
        "length" => "max_tokens".to_string(),
        other => other.to_string(),
    }
}

/// Handle one SSE frame (one or more `data:` lines separated from the next
/// frame by a blank line).
pub fn handle_frame(frame: &str, state: &mut SseState, sink: &mut dyn FnMut(StreamEvent)) {
    for line in frame.lines() {
        let Some(payload) = line.strip_prefix("data:") else {
            continue;
        };
        let payload = payload.trim();
        if payload.is_empty() || payload == "[DONE]" {
            continue;
        }
        let Ok(value) = serde_json::from_str::<Value>(payload) else {
            continue;
        };

        // Mid-stream errors arrive as {"error": {...}} payloads.
        if let Some(err) = value.get("error") {
            let message = err
                .get("message")
                .and_then(|m| m.as_str())
                .map(str::to_string)
                .unwrap_or_else(|| err.to_string());
            sink(StreamEvent::Error { message });
            continue;
        }

        let Some(choice) = value.pointer("/choices/0") else {
            continue;
        };

        if let Some(delta) = choice.get("delta") {
            // Reasoning deltas: DeepSeek/vLLM emit `reasoning_content`, some
            // proxies emit `reasoning`. Surfaced as a thinking block with a
            // synthetic index 0. No signature is emitted, so the frontend
            // displays it but doesn't round-trip it — which is correct for
            // OpenAI-style endpoints.
            let reasoning = delta
                .get("reasoning_content")
                .or_else(|| delta.get("reasoning"))
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty());
            if let Some(text) = reasoning {
                if !state.thinking_open {
                    state.thinking_open = true;
                    sink(StreamEvent::ThinkingStart { index: 0 });
                }
                sink(StreamEvent::ThinkingDelta {
                    index: 0,
                    text: text.to_string(),
                });
            }

            if let Some(text) = delta
                .get("content")
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())
            {
                state.close_thinking(sink);
                sink(StreamEvent::TextDelta {
                    text: text.to_string(),
                });
            }

            if let Some(tool_calls) = delta.get("tool_calls").and_then(|v| v.as_array()) {
                state.close_thinking(sink);
                for tc in tool_calls {
                    let index = tc.get("index").and_then(|v| v.as_i64()).unwrap_or(0);
                    if !state.tool_ids.contains_key(&index) {
                        let id = tc
                            .get("id")
                            .and_then(|v| v.as_str())
                            .map(str::to_string)
                            .unwrap_or_else(|| format!("call_{index}"));
                        let name = tc
                            .pointer("/function/name")
                            .and_then(|v| v.as_str())
                            .unwrap_or("")
                            .to_string();
                        state.tool_ids.insert(index, id.clone());
                        state.open_tools.push(id.clone());
                        sink(StreamEvent::ToolUseStart { id, name });
                    }
                    if let Some(args) = tc
                        .pointer("/function/arguments")
                        .and_then(|v| v.as_str())
                        .filter(|s| !s.is_empty())
                    {
                        if let Some(id) = state.tool_ids.get(&index) {
                            sink(StreamEvent::ToolUseInputDelta {
                                id: id.clone(),
                                partial_json: args.to_string(),
                            });
                        }
                    }
                }
            }
        }

        if let Some(reason) = choice.get("finish_reason").and_then(|v| v.as_str()) {
            state.close_thinking(sink);
            state.close_tools(sink);
            state.stop_reason = Some(map_finish_reason(reason));
        }
    }
}

#[allow(clippy::too_many_arguments)]
pub async fn run_stream(
    base_url: &str,
    api_key: &str,
    model: &str,
    system: Option<String>,
    messages: Vec<ChatMessage>,
    tools: Option<Vec<ToolDef>>,
    thinking_budget: Option<u32>,
    on_event: &Channel<StreamEvent>,
    cancel: &Notify,
) -> Result<(), ChatError> {
    let mut req = json!({
        "model": model,
        "stream": true,
        "messages": build_messages(system.as_deref(), &messages),
    });
    if let Some(tools) = tools.filter(|t| !t.is_empty()) {
        req["tools"] = Value::Array(build_tools(&tools));
    }
    // Anthropic-style extended-thinking budget. LiteLLM passes `thinking`
    // through to models that support it; reasoning models that manage their
    // own budget (DeepSeek etc.) emit `reasoning_content` regardless. Only
    // added when the user enabled thinking, so plain OpenAI endpoints never
    // see an unknown parameter by default.
    if let Some(budget) = thinking_budget.filter(|b| *b > 0) {
        req["thinking"] = json!({ "type": "enabled", "budget_tokens": budget });
    }

    let url = format!("{}/chat/completions", base_url.trim_end_matches('/'));
    let client = reqwest::Client::new();
    let mut builder = client
        .post(&url)
        .header("content-type", "application/json")
        .json(&req);
    if !api_key.is_empty() {
        builder = builder.header("authorization", format!("Bearer {api_key}"));
    }

    let resp = tokio::select! {
        r = builder.send() => r?,
        _ = cancel.notified() => {
            let _ = on_event.send(StreamEvent::Done { stop_reason: Some("cancelled".into()) });
            return Ok(());
        }
    };

    if !resp.status().is_success() {
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        return Err(ChatError::Api(format!("{status}: {body}")));
    }

    let mut stream = resp.bytes_stream();
    let mut buf = String::new();
    let mut state = SseState::default();

    loop {
        tokio::select! {
            biased;
            _ = cancel.notified() => {
                drop(stream);
                let _ = on_event.send(StreamEvent::Done { stop_reason: Some("cancelled".into()) });
                return Ok(());
            }
            chunk = stream.next() => {
                let Some(chunk) = chunk else { break };
                let bytes = chunk?;
                buf.push_str(&String::from_utf8_lossy(&bytes));

                while let Some(idx) = buf.find("\n\n") {
                    let frame = buf[..idx].to_string();
                    buf.drain(..idx + 2);
                    let mut sink = |e: StreamEvent| { let _ = on_event.send(e); };
                    handle_frame(&frame, &mut state, &mut sink);
                }
            }
        }
    }

    // Flush anything still open if the stream ended without a finish_reason.
    let mut sink = |e: StreamEvent| {
        let _ = on_event.send(e);
    };
    state.close_thinking(&mut sink);
    state.close_tools(&mut sink);

    let _ = on_event.send(StreamEvent::Done {
        stop_reason: state.stop_reason,
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run_frames(frames: &[&str]) -> Vec<StreamEvent> {
        let mut state = SseState::default();
        let mut events = Vec::new();
        for frame in frames {
            let mut sink = |e: StreamEvent| events.push(e);
            handle_frame(frame, &mut state, &mut sink);
        }
        let mut sink = |e: StreamEvent| events.push(e);
        state.close_thinking(&mut sink);
        state.close_tools(&mut sink);
        events.push(StreamEvent::Done {
            stop_reason: state.stop_reason.clone(),
        });
        events
    }

    // Request building -----------------------------------------------------

    #[test]
    fn builds_system_user_and_assistant_messages() {
        let messages = vec![
            ChatMessage {
                role: "user".into(),
                content: vec![ContentBlock::Text { text: "hi".into() }],
            },
            ChatMessage {
                role: "assistant".into(),
                content: vec![ContentBlock::Text { text: "hello".into() }],
            },
        ];
        let out = build_messages(Some("be nice"), &messages);
        assert_eq!(out.len(), 3);
        assert_eq!(out[0]["role"], "system");
        assert_eq!(out[0]["content"], "be nice");
        assert_eq!(out[1]["role"], "user");
        assert_eq!(out[1]["content"], "hi");
        assert_eq!(out[2]["role"], "assistant");
        assert_eq!(out[2]["content"], "hello");
    }

    #[test]
    fn image_blocks_become_image_url_parts() {
        let messages = vec![ChatMessage {
            role: "user".into(),
            content: vec![
                ContentBlock::Text {
                    text: "what is this?".into(),
                },
                ContentBlock::Image {
                    source: crate::chat::ImageSource {
                        kind: "base64".into(),
                        media_type: "image/png".into(),
                        data: "AAAA".into(),
                    },
                },
            ],
        }];
        let out = build_messages(None, &messages);
        assert_eq!(out.len(), 1);
        let parts = out[0]["content"].as_array().expect("parts array");
        assert_eq!(parts.len(), 2);
        assert_eq!(parts[0]["type"], "text");
        assert_eq!(parts[0]["text"], "what is this?");
        assert_eq!(parts[1]["type"], "image_url");
        assert_eq!(
            parts[1]["image_url"]["url"],
            "data:image/png;base64,AAAA"
        );
    }

    #[test]
    fn text_only_user_message_stays_a_plain_string() {
        let messages = vec![ChatMessage {
            role: "user".into(),
            content: vec![ContentBlock::Text { text: "hi".into() }],
        }];
        let out = build_messages(None, &messages);
        assert_eq!(out[0]["content"], "hi");
    }

    #[test]
    fn tool_use_becomes_tool_calls_and_results_become_tool_messages() {
        let messages = vec![
            ChatMessage {
                role: "assistant".into(),
                content: vec![ContentBlock::ToolUse {
                    id: "call_1".into(),
                    name: "run_python".into(),
                    input: json!({"code": "1+1"}),
                }],
            },
            ChatMessage {
                role: "user".into(),
                content: vec![ContentBlock::ToolResult {
                    tool_use_id: "call_1".into(),
                    content: "2".into(),
                    is_error: None,
                }],
            },
        ];
        let out = build_messages(None, &messages);
        assert_eq!(out.len(), 2);
        assert_eq!(out[0]["role"], "assistant");
        assert_eq!(out[0]["content"], Value::Null);
        assert_eq!(out[0]["tool_calls"][0]["id"], "call_1");
        assert_eq!(out[0]["tool_calls"][0]["function"]["name"], "run_python");
        assert_eq!(
            out[0]["tool_calls"][0]["function"]["arguments"],
            r#"{"code":"1+1"}"#
        );
        assert_eq!(out[1]["role"], "tool");
        assert_eq!(out[1]["tool_call_id"], "call_1");
        assert_eq!(out[1]["content"], "2");
    }

    #[test]
    fn thinking_blocks_are_dropped_from_history() {
        let messages = vec![ChatMessage {
            role: "assistant".into(),
            content: vec![
                ContentBlock::Thinking {
                    thinking: "hmm".into(),
                    signature: "sig".into(),
                },
                ContentBlock::Text { text: "answer".into() },
            ],
        }];
        let out = build_messages(None, &messages);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0]["content"], "answer");
        assert!(out[0].get("tool_calls").is_none());
    }

    #[test]
    fn builds_function_tools() {
        let tools = vec![ToolDef {
            name: "run_python".into(),
            description: "Run code".into(),
            input_schema: json!({"type": "object"}),
        }];
        let out = build_tools(&tools);
        assert_eq!(out[0]["type"], "function");
        assert_eq!(out[0]["function"]["name"], "run_python");
        assert_eq!(out[0]["function"]["parameters"]["type"], "object");
    }

    // SSE parsing -----------------------------------------------------------

    #[test]
    fn parses_text_stream() {
        let frames = [
            r#"data: {"choices":[{"index":0,"delta":{"role":"assistant","content":""}}]}"#,
            r#"data: {"choices":[{"index":0,"delta":{"content":"Hi "}}]}"#,
            r#"data: {"choices":[{"index":0,"delta":{"content":"there"}}]}"#,
            r#"data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}"#,
            "data: [DONE]",
        ];
        let events = run_frames(&frames);
        let texts: Vec<&str> = events
            .iter()
            .filter_map(|e| match e {
                StreamEvent::TextDelta { text } => Some(text.as_str()),
                _ => None,
            })
            .collect();
        assert_eq!(texts, vec!["Hi ", "there"]);
        match events.last().unwrap() {
            StreamEvent::Done { stop_reason } => {
                assert_eq!(stop_reason.as_deref(), Some("end_turn"))
            }
            other => panic!("expected Done, got {other:?}"),
        }
    }

    #[test]
    fn parses_streamed_tool_call() {
        let frames = [
            r#"data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"call_abc","type":"function","function":{"name":"run_python","arguments":""}}]}}]}"#,
            r#"data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":"{\"code\""}}]}}]}"#,
            r#"data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":":\"x\"}"}}]}}]}"#,
            r#"data: {"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}"#,
            "data: [DONE]",
        ];
        let events = run_frames(&frames);

        let mut starts = 0;
        let mut deltas: Vec<String> = vec![];
        let mut stops = 0;
        let mut stop_reason = None;
        for ev in &events {
            match ev {
                StreamEvent::ToolUseStart { id, name } => {
                    assert_eq!(id, "call_abc");
                    assert_eq!(name, "run_python");
                    starts += 1;
                }
                StreamEvent::ToolUseInputDelta { id, partial_json } => {
                    assert_eq!(id, "call_abc");
                    deltas.push(partial_json.clone());
                }
                StreamEvent::ToolUseStop { id } => {
                    assert_eq!(id, "call_abc");
                    stops += 1;
                }
                StreamEvent::Done { stop_reason: r } => stop_reason = r.clone(),
                _ => {}
            }
        }
        assert_eq!(starts, 1);
        assert_eq!(stops, 1);
        assert_eq!(deltas.concat(), r#"{"code":"x"}"#);
        assert_eq!(stop_reason.as_deref(), Some("tool_use"));
    }

    #[test]
    fn parses_parallel_tool_calls_by_index() {
        let frames = [
            r#"data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"call_a","function":{"name":"f1","arguments":"{}"}}]}}]}"#,
            r#"data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":1,"id":"call_b","function":{"name":"f2","arguments":"{}"}}]}}]}"#,
            r#"data: {"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}"#,
        ];
        let events = run_frames(&frames);
        let starts: Vec<(&str, &str)> = events
            .iter()
            .filter_map(|e| match e {
                StreamEvent::ToolUseStart { id, name } => Some((id.as_str(), name.as_str())),
                _ => None,
            })
            .collect();
        assert_eq!(starts, vec![("call_a", "f1"), ("call_b", "f2")]);
        let stops: Vec<&str> = events
            .iter()
            .filter_map(|e| match e {
                StreamEvent::ToolUseStop { id } => Some(id.as_str()),
                _ => None,
            })
            .collect();
        assert_eq!(stops, vec!["call_a", "call_b"]);
    }

    #[test]
    fn parses_reasoning_content_as_thinking() {
        let frames = [
            r#"data: {"choices":[{"index":0,"delta":{"reasoning_content":"let me "}}]}"#,
            r#"data: {"choices":[{"index":0,"delta":{"reasoning_content":"think"}}]}"#,
            r#"data: {"choices":[{"index":0,"delta":{"content":"Answer"}}]}"#,
            r#"data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}"#,
        ];
        let events = run_frames(&frames);

        assert!(matches!(events[0], StreamEvent::ThinkingStart { index: 0 }));
        let thinking: String = events
            .iter()
            .filter_map(|e| match e {
                StreamEvent::ThinkingDelta { text, .. } => Some(text.as_str()),
                _ => None,
            })
            .collect();
        assert_eq!(thinking, "let me think");

        // ThinkingStop must arrive before the text starts.
        let stop_pos = events
            .iter()
            .position(|e| matches!(e, StreamEvent::ThinkingStop { .. }))
            .unwrap();
        let text_pos = events
            .iter()
            .position(|e| matches!(e, StreamEvent::TextDelta { .. }))
            .unwrap();
        assert!(stop_pos < text_pos);
    }

    #[test]
    fn surfaces_error_payloads() {
        let frames = [r#"data: {"error":{"message":"model not found","type":"invalid_request_error"}}"#];
        let events = run_frames(&frames);
        assert!(events.iter().any(|e| matches!(
            e,
            StreamEvent::Error { message } if message == "model not found"
        )));
    }

    #[test]
    fn length_maps_to_max_tokens() {
        let frames =
            [r#"data: {"choices":[{"index":0,"delta":{"content":"x"},"finish_reason":"length"}]}"#];
        let events = run_frames(&frames);
        match events.last().unwrap() {
            StreamEvent::Done { stop_reason } => {
                assert_eq!(stop_reason.as_deref(), Some("max_tokens"))
            }
            other => panic!("expected Done, got {other:?}"),
        }
    }

    #[test]
    fn stream_end_without_finish_reason_closes_open_tools() {
        let frames = [
            r#"data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"call_x","function":{"name":"f","arguments":"{"}}]}}]}"#,
        ];
        let events = run_frames(&frames);
        assert!(events
            .iter()
            .any(|e| matches!(e, StreamEvent::ToolUseStop { id } if id == "call_x")));
    }
}
