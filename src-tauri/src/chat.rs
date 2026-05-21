use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use tauri::ipc::Channel;
use tokio::sync::Notify;

/// In-flight stream cancellation handles, keyed by a client-supplied stream id.
/// Inserted at the top of `chat_stream`, removed when the stream exits.
/// `chat_cancel` looks up by id and triggers the `Notify`, which wakes up the
/// streaming `select!` and lets the request connection drop cleanly.
#[derive(Default)]
pub struct CancelMap(Mutex<HashMap<String, Arc<Notify>>>);

#[derive(Debug, thiserror::Error)]
pub enum ChatError {
    #[error("missing API key — set it in Settings")]
    MissingKey,
    #[error("http: {0}")]
    Http(#[from] reqwest::Error),
    #[error("anthropic: {0}")]
    Anthropic(String),
}

impl serde::Serialize for ChatError {
    fn serialize<S: serde::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        s.serialize_str(&self.to_string())
    }
}

#[derive(Debug, Deserialize, Serialize, Clone)]
#[serde(tag = "type")]
pub enum ContentBlock {
    #[serde(rename = "text")]
    Text { text: String },
    #[serde(rename = "tool_use")]
    ToolUse {
        id: String,
        name: String,
        input: serde_json::Value,
    },
    #[serde(rename = "tool_result")]
    ToolResult {
        tool_use_id: String,
        content: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        is_error: Option<bool>,
    },
    // Extended thinking: text plus an opaque cryptographic signature.
    // Anthropic requires the signature verbatim when this block is echoed
    // back in conversation history; sending an empty/missing signature returns
    // 400 invalid_request_error.
    #[serde(rename = "thinking")]
    Thinking { thinking: String, signature: String },
    // Redacted thinking has no text — just an opaque blob we must round-trip.
    #[serde(rename = "redacted_thinking")]
    RedactedThinking { data: String },
}

#[derive(Debug, Deserialize)]
pub struct ChatMessage {
    pub role: String,
    pub content: Vec<ContentBlock>,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct ToolDef {
    pub name: String,
    pub description: String,
    pub input_schema: serde_json::Value,
}

#[derive(Debug, Serialize, Clone)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum StreamEvent {
    TextDelta {
        text: String,
    },
    ToolUseStart {
        id: String,
        name: String,
    },
    ToolUseInputDelta {
        id: String,
        partial_json: String,
    },
    ToolUseStop {
        id: String,
    },
    // Thinking events. `index` is the Anthropic content_block index — JS uses
    // it to associate deltas with the right reasoning part.
    ThinkingStart {
        index: i64,
    },
    ThinkingDelta {
        index: i64,
        text: String,
    },
    ThinkingSignature {
        index: i64,
        signature: String,
    },
    ThinkingStop {
        index: i64,
    },
    RedactedThinking {
        index: i64,
        data: String,
    },
    Done {
        #[serde(skip_serializing_if = "Option::is_none")]
        stop_reason: Option<String>,
    },
    Error {
        message: String,
    },
}

#[derive(Debug, Serialize, Clone, Copy)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ThinkingConfig {
    Enabled { budget_tokens: u32 },
}

#[derive(Serialize)]
struct AnthropicMessage<'a> {
    role: &'a str,
    content: &'a Vec<ContentBlock>,
}

#[derive(Serialize)]
struct AnthropicRequest<'a> {
    model: &'a str,
    max_tokens: u32,
    stream: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    system: Option<&'a str>,
    messages: Vec<AnthropicMessage<'a>>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    tools: Vec<ToolDef>,
    #[serde(skip_serializing_if = "Option::is_none")]
    thinking: Option<ThinkingConfig>,
}

enum BlockKind {
    Text,
    ToolUse { id: String },
    Thinking,
}

#[tauri::command]
pub async fn chat_stream(
    api_key: String,
    api_base: Option<String>,
    model: String,
    system: Option<String>,
    messages: Vec<ChatMessage>,
    tools: Option<Vec<ToolDef>>,
    thinking_budget: Option<u32>,
    stream_id: String,
    on_event: Channel<StreamEvent>,
    cancel_map: tauri::State<'_, CancelMap>,
) -> Result<(), ChatError> {
    if api_key.trim().is_empty() {
        return Err(ChatError::MissingKey);
    }

    // Register a cancellation handle for this stream. The frontend invokes
    // `chat_cancel(stream_id)` to signal abort; we honor it via tokio::select!.
    let cancel = Arc::new(Notify::new());
    cancel_map
        .0
        .lock()
        .unwrap()
        .insert(stream_id.clone(), Arc::clone(&cancel));

    // Pulled into its own scope so we can always run the deregister step below
    // regardless of how we exit (success, http error, cancel).
    let result = run_stream(
        api_key,
        api_base,
        model,
        system,
        messages,
        tools,
        thinking_budget,
        &on_event,
        &cancel,
    )
    .await;

    cancel_map.0.lock().unwrap().remove(&stream_id);
    result
}

/// List models advertised by an OpenAI-compatible endpoint (LiteLLM, vLLM, …).
/// Returns the `id` field of each entry in the standard `{ "data": [...] }`
/// response. Used by Settings to populate the model dropdown when the user
/// configures a custom API base URL.
#[tauri::command]
pub async fn list_models(api_base: String, api_key: String) -> Result<Vec<String>, ChatError> {
    let base = api_base.trim().trim_end_matches('/');
    if base.is_empty() {
        return Ok(vec![]);
    }
    let url = format!("{base}/models");
    let client = reqwest::Client::new();
    let resp = client
        .get(&url)
        .header("authorization", format!("Bearer {api_key}"))
        .header("x-api-key", &api_key)
        .send()
        .await?;
    if !resp.status().is_success() {
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        return Err(ChatError::Anthropic(format!("{status}: {body}")));
    }
    let v: serde_json::Value = resp.json().await?;
    let ids: Vec<String> = v
        .get("data")
        .and_then(|d| d.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|m| m.get("id").and_then(|i| i.as_str()).map(str::to_string))
                .collect()
        })
        .unwrap_or_default();
    Ok(ids)
}

#[tauri::command]
pub fn chat_cancel(stream_id: String, cancel_map: tauri::State<'_, CancelMap>) {
    if let Some(notify) = cancel_map.0.lock().unwrap().get(&stream_id) {
        notify.notify_waiters();
    }
}

async fn run_stream(
    api_key: String,
    api_base: Option<String>,
    model: String,
    system: Option<String>,
    messages: Vec<ChatMessage>,
    tools: Option<Vec<ToolDef>>,
    thinking_budget: Option<u32>,
    on_event: &Channel<StreamEvent>,
    cancel: &Notify,
) -> Result<(), ChatError> {
    let anthropic_messages: Vec<AnthropicMessage> = messages
        .iter()
        .filter(|m| m.role == "user" || m.role == "assistant")
        .map(|m| AnthropicMessage {
            role: m.role.as_str(),
            content: &m.content,
        })
        .collect();

    // Anthropic requires max_tokens > thinking.budget_tokens. We layer 4096
    // tokens of response headroom on top of the thinking budget so the model
    // can actually answer after thinking.
    let (max_tokens, thinking) = match thinking_budget.filter(|b| *b > 0) {
        Some(budget) => (
            budget.saturating_add(4096),
            Some(ThinkingConfig::Enabled { budget_tokens: budget }),
        ),
        None => (4096, None),
    };

    let req = AnthropicRequest {
        model: &model,
        max_tokens,
        stream: true,
        system: system.as_deref(),
        messages: anthropic_messages,
        tools: tools.unwrap_or_default(),
        thinking,
    };

    let client = reqwest::Client::new();

    // Build the messages endpoint. If the user configured an api_base (e.g. a
    // LiteLLM proxy's Anthropic-format passthrough at `https://host/v1`) we
    // append `/messages` to it; otherwise default to the public Anthropic API.
    let url = match api_base.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(base) => format!("{}/messages", base.trim_end_matches('/')),
        None => "https://api.anthropic.com/v1/messages".to_string(),
    };

    // Race the request itself against cancel: if the user clicks Stop before
    // the response headers come back, we still want to abort.
    let resp = tokio::select! {
        r = client
            .post(&url)
            .header("x-api-key", &api_key)
            .header("authorization", format!("Bearer {api_key}"))
            .header("anthropic-version", "2023-06-01")
            .header("content-type", "application/json")
            .json(&req)
            .send() => r?,
        _ = cancel.notified() => {
            let _ = on_event.send(StreamEvent::Done { stop_reason: Some("cancelled".into()) });
            return Ok(());
        }
    };

    if !resp.status().is_success() {
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        return Err(ChatError::Anthropic(format!("{status}: {body}")));
    }

    let mut stream = resp.bytes_stream();
    let mut buf = String::new();
    let mut blocks: HashMap<i64, BlockKind> = HashMap::new();
    let mut stop_reason: Option<String> = None;

    loop {
        tokio::select! {
            biased;
            _ = cancel.notified() => {
                // Drop the response stream → underlying connection closes.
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
                    handle_frame(&frame, on_event, &mut blocks, &mut stop_reason);
                }
            }
        }
    }

    let _ = on_event.send(StreamEvent::Done { stop_reason });
    Ok(())
}

fn handle_frame(
    frame: &str,
    on_event: &Channel<StreamEvent>,
    blocks: &mut HashMap<i64, BlockKind>,
    stop_reason: &mut Option<String>,
) {
    for line in frame.lines() {
        let Some(payload) = line.strip_prefix("data:") else {
            continue;
        };
        let payload = payload.trim();
        if payload.is_empty() {
            continue;
        }

        let Ok(value) = serde_json::from_str::<serde_json::Value>(payload) else {
            continue;
        };

        let event_type = value.get("type").and_then(|v| v.as_str()).unwrap_or("");
        match event_type {
            "content_block_start" => {
                let index = value.get("index").and_then(|v| v.as_i64()).unwrap_or(-1);
                let block_type = value
                    .pointer("/content_block/type")
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                match block_type {
                    "text" => {
                        blocks.insert(index, BlockKind::Text);
                    }
                    "tool_use" => {
                        let id = value
                            .pointer("/content_block/id")
                            .and_then(|v| v.as_str())
                            .unwrap_or("")
                            .to_string();
                        let name = value
                            .pointer("/content_block/name")
                            .and_then(|v| v.as_str())
                            .unwrap_or("")
                            .to_string();
                        blocks.insert(
                            index,
                            BlockKind::ToolUse { id: id.clone() },
                        );
                        let _ = on_event.send(StreamEvent::ToolUseStart { id, name });
                    }
                    "thinking" => {
                        blocks.insert(index, BlockKind::Thinking);
                        let _ = on_event.send(StreamEvent::ThinkingStart { index });
                    }
                    "redacted_thinking" => {
                        // No streaming for redacted thinking — the opaque `data`
                        // arrives once on start and must be round-tripped verbatim.
                        let data = value
                            .pointer("/content_block/data")
                            .and_then(|v| v.as_str())
                            .unwrap_or("")
                            .to_string();
                        let _ = on_event.send(StreamEvent::RedactedThinking { index, data });
                    }
                    _ => {}
                }
            }
            "content_block_delta" => {
                let index = value.get("index").and_then(|v| v.as_i64()).unwrap_or(-1);
                let delta_type = value
                    .pointer("/delta/type")
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                match delta_type {
                    "text_delta" => {
                        if let Some(text) =
                            value.pointer("/delta/text").and_then(|v| v.as_str())
                        {
                            let _ = on_event.send(StreamEvent::TextDelta {
                                text: text.to_string(),
                            });
                        }
                    }
                    "input_json_delta" => {
                        if let Some(BlockKind::ToolUse { id }) = blocks.get(&index) {
                            if let Some(partial) = value
                                .pointer("/delta/partial_json")
                                .and_then(|v| v.as_str())
                            {
                                let _ = on_event.send(StreamEvent::ToolUseInputDelta {
                                    id: id.clone(),
                                    partial_json: partial.to_string(),
                                });
                            }
                        }
                    }
                    "thinking_delta" => {
                        if let Some(text) =
                            value.pointer("/delta/thinking").and_then(|v| v.as_str())
                        {
                            let _ = on_event.send(StreamEvent::ThinkingDelta {
                                index,
                                text: text.to_string(),
                            });
                        }
                    }
                    "signature_delta" => {
                        if let Some(sig) = value
                            .pointer("/delta/signature")
                            .and_then(|v| v.as_str())
                        {
                            let _ = on_event.send(StreamEvent::ThinkingSignature {
                                index,
                                signature: sig.to_string(),
                            });
                        }
                    }
                    _ => {}
                }
            }
            "content_block_stop" => {
                let index = value.get("index").and_then(|v| v.as_i64()).unwrap_or(-1);
                match blocks.get(&index) {
                    Some(BlockKind::ToolUse { id }) => {
                        let _ = on_event.send(StreamEvent::ToolUseStop { id: id.clone() });
                    }
                    Some(BlockKind::Thinking) => {
                        let _ = on_event.send(StreamEvent::ThinkingStop { index });
                    }
                    _ => {}
                }
            }
            "message_delta" => {
                if let Some(reason) = value
                    .pointer("/delta/stop_reason")
                    .and_then(|v| v.as_str())
                {
                    *stop_reason = Some(reason.to_string());
                }
            }
            "error" => {
                let message = value
                    .pointer("/error/message")
                    .and_then(|v| v.as_str())
                    .unwrap_or("unknown error")
                    .to_string();
                let _ = on_event.send(StreamEvent::Error { message });
            }
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn serialize(event: &StreamEvent) -> serde_json::Value {
        serde_json::to_value(event).unwrap()
    }

    #[test]
    fn stream_event_uses_camel_case_kind() {
        let v = serialize(&StreamEvent::TextDelta {
            text: "hi".into(),
        });
        assert_eq!(v["kind"], "textDelta");
        assert_eq!(v["text"], "hi");
    }

    #[test]
    fn tool_use_input_delta_field_is_camel_case() {
        // Regression: rename_all_fields = "camelCase" must rename
        // partial_json -> partialJson, otherwise the JS adapter reads
        // `event.partialJson` as undefined and tool args never accumulate.
        let v = serialize(&StreamEvent::ToolUseInputDelta {
            id: "toolu_x".into(),
            partial_json: "{\"k\":1}".into(),
        });
        assert_eq!(v["kind"], "toolUseInputDelta");
        assert_eq!(v["partialJson"], "{\"k\":1}");
        assert!(v.get("partial_json").is_none());
    }

    #[test]
    fn done_stop_reason_is_camel_case() {
        let v = serialize(&StreamEvent::Done {
            stop_reason: Some("tool_use".into()),
        });
        assert_eq!(v["kind"], "done");
        assert_eq!(v["stopReason"], "tool_use");
        assert!(v.get("stop_reason").is_none());
    }

    #[test]
    fn done_omits_stop_reason_when_none() {
        let v = serialize(&StreamEvent::Done { stop_reason: None });
        assert_eq!(v["kind"], "done");
        assert!(v.get("stopReason").is_none());
    }

    #[test]
    fn content_block_serialises_with_snake_case_type() {
        let v = serde_json::to_value(ContentBlock::ToolResult {
            tool_use_id: "tu".into(),
            content: "out".into(),
            is_error: Some(true),
        })
        .unwrap();
        assert_eq!(v["type"], "tool_result");
        assert_eq!(v["tool_use_id"], "tu");
        assert_eq!(v["is_error"], true);
    }

    // SSE parser tests ----------------------------------------------------

    fn drain(events: &std::sync::Arc<std::sync::Mutex<Vec<StreamEvent>>>) -> Vec<StreamEvent> {
        std::mem::take(&mut *events.lock().unwrap())
    }

    fn run_frames(frames: &[&str]) -> Vec<StreamEvent> {
        // We can't easily build a real tauri Channel in tests, but handle_frame
        // only uses Channel::send, which we mimic by collecting via a closure.
        // Re-implement the inner state machine for testing.
        let collected = std::sync::Arc::new(std::sync::Mutex::new(Vec::<StreamEvent>::new()));
        let mut blocks: HashMap<i64, BlockKind> = HashMap::new();
        let mut stop_reason: Option<String> = None;

        for frame in frames {
            let lines = frame.lines();
            for line in lines {
                let Some(payload) = line.strip_prefix("data:") else {
                    continue;
                };
                let payload = payload.trim();
                if payload.is_empty() {
                    continue;
                }
                let Ok(value) = serde_json::from_str::<serde_json::Value>(payload) else {
                    continue;
                };
                let event_type = value.get("type").and_then(|v| v.as_str()).unwrap_or("");
                let push = |e: StreamEvent| collected.lock().unwrap().push(e);
                match event_type {
                    "content_block_start" => {
                        let index = value.get("index").and_then(|v| v.as_i64()).unwrap_or(-1);
                        let block_type = value
                            .pointer("/content_block/type")
                            .and_then(|v| v.as_str())
                            .unwrap_or("");
                        if block_type == "tool_use" {
                            let id = value
                                .pointer("/content_block/id")
                                .and_then(|v| v.as_str())
                                .unwrap_or("")
                                .to_string();
                            let name = value
                                .pointer("/content_block/name")
                                .and_then(|v| v.as_str())
                                .unwrap_or("")
                                .to_string();
                            blocks.insert(index, BlockKind::ToolUse { id: id.clone() });
                            push(StreamEvent::ToolUseStart { id, name });
                        } else if block_type == "text" {
                            blocks.insert(index, BlockKind::Text);
                        } else if block_type == "thinking" {
                            blocks.insert(index, BlockKind::Thinking);
                            push(StreamEvent::ThinkingStart { index });
                        } else if block_type == "redacted_thinking" {
                            let data = value
                                .pointer("/content_block/data")
                                .and_then(|v| v.as_str())
                                .unwrap_or("")
                                .to_string();
                            push(StreamEvent::RedactedThinking { index, data });
                        }
                    }
                    "content_block_delta" => {
                        let index = value.get("index").and_then(|v| v.as_i64()).unwrap_or(-1);
                        let delta_type = value
                            .pointer("/delta/type")
                            .and_then(|v| v.as_str())
                            .unwrap_or("");
                        match delta_type {
                            "text_delta" => {
                                if let Some(text) = value.pointer("/delta/text").and_then(|v| v.as_str()) {
                                    push(StreamEvent::TextDelta { text: text.into() });
                                }
                            }
                            "input_json_delta" => {
                                if let Some(BlockKind::ToolUse { id }) = blocks.get(&index) {
                                    if let Some(p) = value
                                        .pointer("/delta/partial_json")
                                        .and_then(|v| v.as_str())
                                    {
                                        push(StreamEvent::ToolUseInputDelta {
                                            id: id.clone(),
                                            partial_json: p.into(),
                                        });
                                    }
                                }
                            }
                            "thinking_delta" => {
                                if let Some(text) =
                                    value.pointer("/delta/thinking").and_then(|v| v.as_str())
                                {
                                    push(StreamEvent::ThinkingDelta {
                                        index,
                                        text: text.into(),
                                    });
                                }
                            }
                            "signature_delta" => {
                                if let Some(sig) = value
                                    .pointer("/delta/signature")
                                    .and_then(|v| v.as_str())
                                {
                                    push(StreamEvent::ThinkingSignature {
                                        index,
                                        signature: sig.into(),
                                    });
                                }
                            }
                            _ => {}
                        }
                    }
                    "content_block_stop" => {
                        let index = value.get("index").and_then(|v| v.as_i64()).unwrap_or(-1);
                        match blocks.get(&index) {
                            Some(BlockKind::ToolUse { id }) => {
                                push(StreamEvent::ToolUseStop { id: id.clone() });
                            }
                            Some(BlockKind::Thinking) => {
                                push(StreamEvent::ThinkingStop { index });
                            }
                            _ => {}
                        }
                    }
                    "message_delta" => {
                        if let Some(r) = value
                            .pointer("/delta/stop_reason")
                            .and_then(|v| v.as_str())
                        {
                            stop_reason = Some(r.to_string());
                        }
                    }
                    _ => {}
                }
            }
        }

        let mut out = drain(&collected);
        out.push(StreamEvent::Done { stop_reason });
        out
    }

    #[test]
    fn parses_text_only_response() {
        let frames = [
            r#"data: {"type":"message_start","message":{}}"#,
            r#"data: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}"#,
            r#"data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Hi "}}"#,
            r#"data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"there"}}"#,
            r#"data: {"type":"content_block_stop","index":0}"#,
            r#"data: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}"#,
            r#"data: {"type":"message_stop"}"#,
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
            StreamEvent::Done { stop_reason } => assert_eq!(stop_reason.as_deref(), Some("end_turn")),
            other => panic!("expected Done, got {other:?}"),
        }
    }

    #[test]
    fn parses_tool_use_with_streamed_input_json() {
        let frames = [
            r#"data: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"toolu_abc","name":"run_python","input":{}}}"#,
            r#"data: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{\"code\""}}"#,
            r#"data: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":":\"x\"}"}}"#,
            r#"data: {"type":"content_block_stop","index":0}"#,
            r#"data: {"type":"message_delta","delta":{"stop_reason":"tool_use"}}"#,
        ];
        let events = run_frames(&frames);

        // Pull out variants we care about.
        let mut starts = 0;
        let mut deltas: Vec<String> = vec![];
        let mut stops = 0;
        let mut stop_reason: Option<String> = None;
        for ev in &events {
            match ev {
                StreamEvent::ToolUseStart { id, name } => {
                    assert_eq!(id, "toolu_abc");
                    assert_eq!(name, "run_python");
                    starts += 1;
                }
                StreamEvent::ToolUseInputDelta { id, partial_json } => {
                    assert_eq!(id, "toolu_abc");
                    deltas.push(partial_json.clone());
                }
                StreamEvent::ToolUseStop { id } => {
                    assert_eq!(id, "toolu_abc");
                    stops += 1;
                }
                StreamEvent::Done { stop_reason: r } => {
                    stop_reason = r.clone();
                }
                _ => {}
            }
        }
        assert_eq!(starts, 1);
        assert_eq!(stops, 1);
        assert_eq!(deltas.concat(), r#"{"code":"x"}"#);
        assert_eq!(stop_reason.as_deref(), Some("tool_use"));
    }

    #[test]
    fn ignores_unknown_event_types_and_pings() {
        let frames = [
            r#"event: ping
data: {"type": "ping"}"#,
            r#"data: {"type":"message_start","message":{}}"#,
        ];
        let events = run_frames(&frames);
        // Only Done should be present (no real content)
        assert_eq!(events.len(), 1);
        assert!(matches!(events[0], StreamEvent::Done { .. }));
    }

    // Thinking ------------------------------------------------------------

    #[test]
    fn thinking_config_serialises_with_snake_case_type() {
        let v = serde_json::to_value(ThinkingConfig::Enabled { budget_tokens: 4096 }).unwrap();
        assert_eq!(v["type"], "enabled");
        assert_eq!(v["budget_tokens"], 4096);
    }

    #[test]
    fn thinking_content_block_round_trips() {
        // Anthropic rejects empty signatures (verified live), so the field is
        // required on the wire — serialize must always emit both fields.
        let block = ContentBlock::Thinking {
            thinking: "let me think".into(),
            signature: "sig123".into(),
        };
        let v = serde_json::to_value(&block).unwrap();
        assert_eq!(v["type"], "thinking");
        assert_eq!(v["thinking"], "let me think");
        assert_eq!(v["signature"], "sig123");
    }

    #[test]
    fn redacted_thinking_content_block_round_trips() {
        let block = ContentBlock::RedactedThinking { data: "blob".into() };
        let v = serde_json::to_value(&block).unwrap();
        assert_eq!(v["type"], "redacted_thinking");
        assert_eq!(v["data"], "blob");
    }

    #[test]
    fn thinking_stream_events_use_camel_case_kind_and_fields() {
        let v = serialize(&StreamEvent::ThinkingDelta {
            index: 0,
            text: "x".into(),
        });
        assert_eq!(v["kind"], "thinkingDelta");
        assert_eq!(v["index"], 0);

        let v = serialize(&StreamEvent::ThinkingSignature {
            index: 0,
            signature: "s".into(),
        });
        assert_eq!(v["kind"], "thinkingSignature");
        assert_eq!(v["signature"], "s");

        let v = serialize(&StreamEvent::RedactedThinking {
            index: 1,
            data: "d".into(),
        });
        assert_eq!(v["kind"], "redactedThinking");
        assert_eq!(v["data"], "d");
    }

    #[test]
    fn parses_thinking_block_from_live_sse_fixture() {
        // Real SSE captured from claude-sonnet-4-6 with thinking enabled.
        let sse = include_str!("../tests/fixtures/thinking_text.sse");
        // Split on blank lines the way the live parser does.
        let frames: Vec<&str> = sse.split("\n\n").collect();
        let events = run_frames(&frames);

        let starts: Vec<i64> = events
            .iter()
            .filter_map(|e| match e {
                StreamEvent::ThinkingStart { index } => Some(*index),
                _ => None,
            })
            .collect();
        assert_eq!(starts, vec![0]);

        let thinking_text: String = events
            .iter()
            .filter_map(|e| match e {
                StreamEvent::ThinkingDelta { text, .. } => Some(text.as_str()),
                _ => None,
            })
            .collect();
        assert!(thinking_text.starts_with("12"), "got: {thinking_text:?}");

        let sigs: Vec<&str> = events
            .iter()
            .filter_map(|e| match e {
                StreamEvent::ThinkingSignature { signature, .. } => Some(signature.as_str()),
                _ => None,
            })
            .collect();
        assert_eq!(sigs.len(), 1, "exactly one signature_delta per thinking block");
        assert!(!sigs[0].is_empty());

        let stops: Vec<i64> = events
            .iter()
            .filter_map(|e| match e {
                StreamEvent::ThinkingStop { index } => Some(*index),
                _ => None,
            })
            .collect();
        assert_eq!(stops, vec![0]);

        // Then the model produced regular text.
        assert!(events
            .iter()
            .any(|e| matches!(e, StreamEvent::TextDelta { .. })));
    }

    #[test]
    fn parses_thinking_then_text_then_tool_use_from_live_sse() {
        // Same model, different prompt: a weather query that forces a tool call.
        // Verifies that thinking + text + tool_use blocks at indices 0/1/2 all
        // get parsed in order.
        let sse = include_str!("../tests/fixtures/thinking_tool.sse");
        let frames: Vec<&str> = sse.split("\n\n").collect();
        let events = run_frames(&frames);

        // Order matters: thinking start (index 0) should come before tool_use start.
        let mut saw_thinking_start = false;
        let mut saw_tool_use_start = false;
        let mut thinking_before_tool = false;
        for ev in &events {
            match ev {
                StreamEvent::ThinkingStart { .. } => {
                    saw_thinking_start = true;
                    if !saw_tool_use_start {
                        thinking_before_tool = true;
                    }
                }
                StreamEvent::ToolUseStart { .. } => {
                    saw_tool_use_start = true;
                }
                _ => {}
            }
        }
        assert!(saw_thinking_start, "expected ThinkingStart in event stream");
        assert!(saw_tool_use_start, "expected ToolUseStart in event stream");
        assert!(
            thinking_before_tool,
            "ThinkingStart must precede ToolUseStart in a thinking+tool turn"
        );

        // Stop reason should be tool_use.
        match events.last().unwrap() {
            StreamEvent::Done { stop_reason } => {
                assert_eq!(stop_reason.as_deref(), Some("tool_use"))
            }
            other => panic!("expected Done, got {other:?}"),
        }
    }
}
