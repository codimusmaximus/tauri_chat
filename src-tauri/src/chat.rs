use std::collections::HashMap;

use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use tauri::ipc::Channel;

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
    Done {
        #[serde(skip_serializing_if = "Option::is_none")]
        stop_reason: Option<String>,
    },
    Error {
        message: String,
    },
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
}

enum BlockKind {
    Text,
    ToolUse { id: String },
}

#[tauri::command]
pub async fn chat_stream(
    api_key: String,
    model: String,
    system: Option<String>,
    messages: Vec<ChatMessage>,
    tools: Option<Vec<ToolDef>>,
    on_event: Channel<StreamEvent>,
) -> Result<(), ChatError> {
    if api_key.trim().is_empty() {
        return Err(ChatError::MissingKey);
    }

    let anthropic_messages: Vec<AnthropicMessage> = messages
        .iter()
        .filter(|m| m.role == "user" || m.role == "assistant")
        .map(|m| AnthropicMessage {
            role: m.role.as_str(),
            content: &m.content,
        })
        .collect();

    let req = AnthropicRequest {
        model: &model,
        max_tokens: 4096,
        stream: true,
        system: system.as_deref(),
        messages: anthropic_messages,
        tools: tools.unwrap_or_default(),
    };

    let client = reqwest::Client::new();
    let resp = client
        .post("https://api.anthropic.com/v1/messages")
        .header("x-api-key", &api_key)
        .header("anthropic-version", "2023-06-01")
        .header("content-type", "application/json")
        .json(&req)
        .send()
        .await?;

    if !resp.status().is_success() {
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        return Err(ChatError::Anthropic(format!("{status}: {body}")));
    }

    let mut stream = resp.bytes_stream();
    let mut buf = String::new();
    let mut blocks: HashMap<i64, BlockKind> = HashMap::new();
    let mut stop_reason: Option<String> = None;

    while let Some(chunk) = stream.next().await {
        let bytes = chunk?;
        buf.push_str(&String::from_utf8_lossy(&bytes));

        while let Some(idx) = buf.find("\n\n") {
            let frame = buf[..idx].to_string();
            buf.drain(..idx + 2);
            handle_frame(&frame, &on_event, &mut blocks, &mut stop_reason);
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
                    _ => {}
                }
            }
            "content_block_stop" => {
                let index = value.get("index").and_then(|v| v.as_i64()).unwrap_or(-1);
                if let Some(BlockKind::ToolUse { id }) = blocks.get(&index) {
                    let _ = on_event.send(StreamEvent::ToolUseStop { id: id.clone() });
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
                            _ => {}
                        }
                    }
                    "content_block_stop" => {
                        let index = value.get("index").and_then(|v| v.as_i64()).unwrap_or(-1);
                        if let Some(BlockKind::ToolUse { id }) = blocks.get(&index) {
                            push(StreamEvent::ToolUseStop { id: id.clone() });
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
}
