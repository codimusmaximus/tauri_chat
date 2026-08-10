use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};
use tauri::ipc::Channel;
use tokio::sync::Notify;

use crate::config;

/// In-flight stream cancellation handles, keyed by a client-supplied stream id.
/// Inserted at the top of `chat_stream`, removed when the stream exits.
/// `chat_cancel` looks up by id and triggers the `Notify`, which wakes up the
/// streaming `select!` and lets the request connection drop cleanly.
#[derive(Default)]
pub struct CancelMap(Mutex<HashMap<String, Arc<Notify>>>);

#[derive(Debug, thiserror::Error)]
pub enum ChatError {
    #[error("config: {0}")]
    Config(String),
    #[error("http: {0}")]
    Http(#[from] reqwest::Error),
    #[error("api: {0}")]
    Api(String),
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
    // Reasoning blocks the frontend may still hold in history (e.g. threads
    // recorded before the native Anthropic path was removed). Accepted for
    // deserialization tolerance; openai.rs drops them when building requests.
    #[serde(rename = "thinking")]
    Thinking { thinking: String, signature: String },
    #[serde(rename = "redacted_thinking")]
    RedactedThinking { data: String },
    // Image input (vision models). Anthropic-shaped block kept as the app's
    // internal format; openai.rs converts to the chat-completions
    // `image_url` data-URI form.
    #[serde(rename = "image")]
    Image { source: ImageSource },
}

#[derive(Debug, Deserialize, Serialize, Clone)]
pub struct ImageSource {
    /// Always "base64" for now.
    #[serde(rename = "type")]
    pub kind: String,
    pub media_type: String,
    pub data: String,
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
    // Reasoning events (`reasoning_content` deltas). `index` keys deltas to
    // a reasoning part on the JS side; the openai path always uses 0.
    ThinkingStart {
        index: i64,
    },
    ThinkingDelta {
        index: i64,
        text: String,
    },
    ThinkingStop {
        index: i64,
    },
    Done {
        #[serde(skip_serializing_if = "Option::is_none")]
        stop_reason: Option<String>,
    },
    Error {
        message: String,
    },
}

#[tauri::command]
pub async fn chat_stream(
    model: String,
    system: Option<String>,
    messages: Vec<ChatMessage>,
    tools: Option<Vec<ToolDef>>,
    thinking_budget: Option<u32>,
    stream_id: String,
    on_event: Channel<StreamEvent>,
    cancel_map: tauri::State<'_, CancelMap>,
) -> Result<(), ChatError> {
    // Config is reloaded per request so ai-playground.json edits apply live.
    let loaded = config::load().map_err(ChatError::Config)?;
    let (_provider_id, provider, model_id) =
        config::resolve_model(&loaded.config, &model).map_err(ChatError::Config)?;
    let base_url = provider.base_url();
    let api_key = provider.api_key();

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
    let result = crate::openai::run_stream(
        &base_url,
        &api_key,
        &model_id,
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

// --- Config surface for the frontend ------------------------------------

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ModelInfo {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ProviderInfo {
    pub id: String,
    pub name: String,
    pub has_key: bool,
    /// Models declared in the config. Empty = the frontend should ask the
    /// endpoint via `list_provider_models`.
    pub models: Vec<ModelInfo>,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct LimitsInfo {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_turns: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub agent_max_turns: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub agent_turn_timeout_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub agent_concurrency: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub agent_max_items: Option<u32>,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ConfigInfo {
    /// Path of the loaded ai-playground.json, or null when running off env defaults.
    pub path: Option<String>,
    pub default_model: Option<String>,
    /// Cheap model for auxiliary calls (tool-call summaries); optional.
    pub small_model: Option<String>,
    pub providers: Vec<ProviderInfo>,
    /// Agent-loop limit overrides; absent fields = frontend defaults.
    pub limits: LimitsInfo,
    /// Extended-thinking budget presets; null = frontend defaults.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub thinking_budgets: Option<Vec<u32>>,
    /// UI label overrides (snake_case keys: welcome_title, …).
    pub labels: std::collections::BTreeMap<String, String>,
    /// System-prompt fragment overrides from `prompts/<name>.md` next to the
    /// config file (snake_case keys; see config::PROMPT_NAMES).
    pub prompts: std::collections::BTreeMap<String, String>,
}

/// Sanitized view of the config (no credentials) for pickers and Settings.
#[tauri::command]
pub fn get_config() -> Result<ConfigInfo, ChatError> {
    let loaded = config::load().map_err(ChatError::Config)?;
    let providers = loaded
        .config
        .provider
        .iter()
        .map(|(id, p)| ProviderInfo {
            id: id.clone(),
            name: p.display_name(id),
            has_key: !p.api_key().is_empty(),
            models: p
                .models
                .iter()
                .map(|(mid, m)| ModelInfo {
                    id: mid.clone(),
                    name: m.name.clone().unwrap_or_else(|| mid.clone()),
                })
                .collect(),
        })
        .collect();
    let limits = &loaded.config.limits;
    Ok(ConfigInfo {
        prompts: config::prompt_overrides(loaded.path.as_deref()),
        path: loaded.path.map(|p| p.display().to_string()),
        default_model: loaded.config.model.clone(),
        small_model: loaded.config.small_model.clone(),
        providers,
        limits: LimitsInfo {
            max_turns: limits.max_turns,
            agent_max_turns: limits.agent_max_turns,
            agent_turn_timeout_ms: limits.agent_turn_timeout_ms,
            agent_concurrency: limits.agent_concurrency,
            agent_max_items: limits.agent_max_items,
        },
        thinking_budgets: loaded.config.thinking_budgets.clone(),
        labels: loaded.config.labels.clone(),
    })
}

/// List models advertised by a configured provider's `GET {base}/models`
/// (the standard OpenAI `{ "data": [{"id": …}] }` shape — LiteLLM, vLLM,
/// OpenAI and Anthropic all serve it). Used for providers with no `models`
/// in config.
#[tauri::command]
pub async fn list_provider_models(provider: String) -> Result<Vec<String>, ChatError> {
    let loaded = config::load().map_err(ChatError::Config)?;
    let Some(p) = loaded.config.provider.get(&provider) else {
        return Err(ChatError::Config(format!("unknown provider \"{provider}\"")));
    };
    let api_key = p.api_key();
    let url = format!("{}/models", p.base_url());
    let client = reqwest::Client::new();
    let mut builder = client.get(&url);
    if !api_key.is_empty() {
        builder = builder
            .header("authorization", format!("Bearer {api_key}"))
            .header("x-api-key", &api_key);
    }
    let resp = builder.send().await?;
    if !resp.status().is_success() {
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        return Err(ChatError::Api(format!("{status}: {body}")));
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
    }
}
