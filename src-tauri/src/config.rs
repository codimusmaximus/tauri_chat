//! opencode-style app configuration.
//!
//! Providers, models and credentials live in an `ai-playground.json` config file
//! instead of the Settings dialog. Search order:
//!
//!   1. `$AI_PLAYGROUND_CONFIG` (explicit path)
//!   2. `ai-playground.json` in the cwd or any ancestor directory (finds the repo
//!      root's config in dev, where the process runs from `src-tauri/`)
//!   3. `$XDG_CONFIG_HOME/ai-playground/ai-playground.json` (or `~/.config/ai-playground/ai-playground.json`)
//!
//! Shape (subset of what opencode uses):
//!
//! ```json
//! {
//!   "model": "litellm/gpt-4o",
//!   "provider": {
//!     "litellm": {
//!       "name": "LiteLLM",
//!       "options": {
//!         "baseURL": "https://llm-hub.example/v1",
//!         "apiKey": "{env:LITELLM_API_KEY}"
//!       },
//!       "models": {
//!         "gpt-4o": { "name": "GPT-4o" }
//!       }
//!     }
//!   }
//! }
//! ```
//!
//! `{env:VAR}` in option strings is replaced with the environment variable's
//! value (empty if unset). Every provider speaks the OpenAI chat-completions
//! protocol (LiteLLM, vLLM, OpenAI, and Anthropic's OpenAI-compat endpoint) —
//! providers differ only by `baseURL`/`apiKey`. An empty `models` map means
//! "ask the endpoint via GET /models".
//!
//! When no config file exists, a provider is synthesized from
//! `LITELLM_API_BASE` / `LITELLM_API_KEY` (and `ANTHROPIC_API_KEY`), so the
//! `.env`-only setup keeps working.

use std::collections::BTreeMap;
use std::path::PathBuf;

use serde::Deserialize;

#[derive(Debug, Deserialize, Default, Clone)]
pub struct AppConfig {
    /// Default model as `provider/model-id` (or a bare model id when it is
    /// unambiguous). Used when the frontend doesn't specify one.
    #[serde(default)]
    pub model: Option<String>,
    /// Cheap/fast model for auxiliary calls (tool-call summaries, titles),
    /// same `provider/model-id` format. Optional — features that need it
    /// degrade gracefully when unset.
    #[serde(default, alias = "smallModel")]
    pub small_model: Option<String>,
    #[serde(default)]
    pub provider: BTreeMap<String, ProviderConfig>,
    /// Agent-loop limits. Every field optional; the frontend owns the
    /// defaults, so an absent field means "built-in default".
    #[serde(default)]
    pub limits: LimitsConfig,
    /// Extended-thinking budget presets offered in the UI (token counts).
    #[serde(default, alias = "thinkingBudgets")]
    pub thinking_budgets: Option<Vec<u32>>,
    /// UI label overrides: welcome_title, welcome_subtitle,
    /// composer_placeholder. Unknown keys pass through to the frontend.
    #[serde(default)]
    pub labels: BTreeMap<String, String>,
}

#[derive(Debug, Deserialize, Default, Clone)]
pub struct LimitsConfig {
    /// Main chat agent loop turns (default 20).
    #[serde(default, alias = "maxTurns")]
    pub max_turns: Option<u32>,
    /// Sub-agent loop turns (default 12).
    #[serde(default, alias = "agentMaxTurns")]
    pub agent_max_turns: Option<u32>,
    /// Per-turn timeout for sub-agent streams in ms (default 180000).
    #[serde(default, alias = "agentTurnTimeoutMs")]
    pub agent_turn_timeout_ms: Option<u64>,
    /// Parallel sub-agent workers for batch items (default 3).
    #[serde(default, alias = "agentConcurrency")]
    pub agent_concurrency: Option<u32>,
    /// Max items per batch run (default 200).
    #[serde(default, alias = "agentMaxItems")]
    pub agent_max_items: Option<u32>,
}

/// Prompt fragment names overridable via `prompts/<name>.md` next to the
/// config file. Built-in defaults live in src/lib/prompts.ts.
pub const PROMPT_NAMES: [&str; 4] = [
    "workspace",
    "python_namespace",
    "figure_refs",
    "sub_agent_contract",
];

/// Read prompt overrides from `<config dir>/prompts/<name>.md`. Missing or
/// empty files mean "use the built-in default"; only present names are
/// returned.
pub fn prompt_overrides(config_path: Option<&std::path::Path>) -> BTreeMap<String, String> {
    let mut out = BTreeMap::new();
    let Some(dir) = config_path.and_then(|p| p.parent()) else {
        return out;
    };
    let prompts = dir.join("prompts");
    for name in PROMPT_NAMES {
        let p = prompts.join(format!("{name}.md"));
        if let Ok(s) = std::fs::read_to_string(&p) {
            let s = s.trim();
            if !s.is_empty() {
                out.insert(name.to_string(), s.to_string());
            }
        }
    }
    out
}

#[derive(Debug, Deserialize, Default, Clone)]
pub struct ProviderConfig {
    /// Display name; falls back to the provider key.
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub options: ProviderOptions,
    /// Model id → display info. Empty = list models from the endpoint.
    #[serde(default)]
    pub models: BTreeMap<String, ModelConfig>,
}

#[derive(Debug, Deserialize, Default, Clone)]
pub struct ProviderOptions {
    #[serde(default, rename = "baseURL")]
    pub base_url: Option<String>,
    #[serde(default, rename = "apiKey")]
    pub api_key: Option<String>,
}

#[derive(Debug, Deserialize, Default, Clone)]
pub struct ModelConfig {
    #[serde(default)]
    pub name: Option<String>,
}

impl ProviderConfig {
    pub fn display_name(&self, id: &str) -> String {
        self.name.clone().unwrap_or_else(|| id.to_string())
    }

    /// API key with `{env:VAR}` resolved. Empty string = no auth header.
    pub fn api_key(&self) -> String {
        self.options
            .api_key
            .as_deref()
            .map(substitute_env)
            .unwrap_or_default()
            .trim()
            .to_string()
    }

    /// Base URL with `{env:VAR}` resolved and no trailing slash; falls back
    /// to OpenAI's public endpoint.
    pub fn base_url(&self) -> String {
        let configured = self
            .options
            .base_url
            .as_deref()
            .map(substitute_env)
            .unwrap_or_default();
        let configured = configured.trim().trim_end_matches('/');
        if !configured.is_empty() {
            return configured.to_string();
        }
        "https://api.openai.com/v1".to_string()
    }
}

/// Replace every `{env:VAR}` with the value of `VAR` (empty when unset).
pub fn substitute_env(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(start) = rest.find("{env:") {
        out.push_str(&rest[..start]);
        let after = &rest[start + 5..];
        match after.find('}') {
            Some(end) => {
                let var = &after[..end];
                out.push_str(&std::env::var(var).unwrap_or_default());
                rest = &after[end + 1..];
            }
            None => {
                // Unterminated — keep literal.
                out.push_str(&rest[start..]);
                rest = "";
            }
        }
    }
    out.push_str(rest);
    out
}

pub fn config_path() -> Option<PathBuf> {
    if let Ok(p) = std::env::var("AI_PLAYGROUND_CONFIG") {
        let p = p.trim();
        if !p.is_empty() {
            return Some(PathBuf::from(p));
        }
    }
    // Search the cwd and its ancestors: in `tauri dev` the process runs from
    // `src-tauri/`, while ai-playground.json lives at the repo root one level up.
    if let Ok(cwd) = std::env::current_dir() {
        for dir in cwd.ancestors() {
            let p = dir.join("ai-playground.json");
            if p.exists() {
                return Some(p);
            }
        }
    }
    let config_dir = std::env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".config")))
        .or_else(|| std::env::var_os("USERPROFILE").map(|h| PathBuf::from(h).join(".config")));
    if let Some(dir) = config_dir {
        let p = dir.join("ai-playground").join("ai-playground.json");
        if p.exists() {
            return Some(p);
        }
    }
    None
}

pub struct LoadedConfig {
    pub path: Option<PathBuf>,
    pub config: AppConfig,
}

/// Load the config file, or synthesize one from environment variables when
/// no file exists. Reloaded on every chat request so edits apply live.
pub fn load() -> Result<LoadedConfig, String> {
    match config_path() {
        Some(path) => {
            let raw = std::fs::read_to_string(&path)
                .map_err(|e| format!("read {}: {e}", path.display()))?;
            let config: AppConfig = serde_json::from_str(&raw)
                .map_err(|e| format!("parse {}: {e}", path.display()))?;
            Ok(LoadedConfig {
                path: Some(path),
                config,
            })
        }
        None => Ok(LoadedConfig {
            path: None,
            config: env_fallback(),
        }),
    }
}

/// No config file: build providers from the same env vars the `.env`-based
/// setup used, so existing installs keep working against the LiteLLM hub.
fn env_fallback() -> AppConfig {
    let get = |key: &str| {
        std::env::var(key)
            .ok()
            .map(|v| v.trim().to_string())
            .filter(|v| !v.is_empty())
    };

    let mut provider = BTreeMap::new();
    if let Some(base) = get("LITELLM_API_BASE") {
        provider.insert(
            "litellm".to_string(),
            ProviderConfig {
                name: Some("LiteLLM".to_string()),
                options: ProviderOptions {
                    base_url: Some(base),
                    api_key: get("LITELLM_API_KEY"),
                },
                models: BTreeMap::new(),
            },
        );
    }
    if let Some(key) = get("ANTHROPIC_API_KEY") {
        let models = [
            ("claude-opus-4-7", "Claude Opus 4.7"),
            ("claude-sonnet-4-6", "Claude Sonnet 4.6"),
            ("claude-haiku-4-5-20251001", "Claude Haiku 4.5"),
        ]
        .into_iter()
        .map(|(id, name)| {
            (
                id.to_string(),
                ModelConfig {
                    name: Some(name.to_string()),
                },
            )
        })
        .collect();
        provider.insert(
            "anthropic".to_string(),
            ProviderConfig {
                name: Some("Anthropic".to_string()),
                options: ProviderOptions {
                    // Anthropic's OpenAI-compat layer (chat completions).
                    base_url: Some("https://api.anthropic.com/v1".to_string()),
                    api_key: Some(key),
                },
                models,
            },
        );
    }
    AppConfig {
        model: get("AI_PLAYGROUND_MODEL"),
        small_model: get("AI_PLAYGROUND_SMALL_MODEL"),
        provider,
        ..Default::default()
    }
}

/// Resolve a model reference to `(provider_id, provider, model_id)`.
///
/// - Empty ref → the config's default `model`.
/// - `provider/rest` where `provider` is a configured provider id → that
///   provider with `rest` as the model id (model ids may contain `/`).
/// - Bare model id → the provider that declares it in `models`, else the
///   only provider if there is exactly one.
pub fn resolve_model<'a>(
    cfg: &'a AppConfig,
    model_ref: &str,
) -> Result<(String, &'a ProviderConfig, String), String> {
    let mut model_ref = model_ref.trim();
    if model_ref.is_empty() {
        model_ref = cfg.model.as_deref().unwrap_or("").trim();
    }
    if model_ref.is_empty() {
        return Err(
            "no model configured — set \"model\": \"provider/model-id\" in ai-playground.json".to_string(),
        );
    }

    if let Some((prov, rest)) = model_ref.split_once('/') {
        if let Some(p) = cfg.provider.get(prov) {
            return Ok((prov.to_string(), p, rest.to_string()));
        }
    }

    for (id, p) in &cfg.provider {
        if p.models.contains_key(model_ref) {
            return Ok((id.clone(), p, model_ref.to_string()));
        }
    }
    if cfg.provider.len() == 1 {
        let (id, p) = cfg.provider.iter().next().unwrap();
        return Ok((id.clone(), p, model_ref.to_string()));
    }

    Err(format!(
        "model \"{model_ref}\" does not match any configured provider — use \"provider/model-id\" (providers: {})",
        cfg.provider.keys().cloned().collect::<Vec<_>>().join(", ")
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse(json: &str) -> AppConfig {
        serde_json::from_str(json).unwrap()
    }

    const SAMPLE: &str = r#"{
        "model": "litellm/gpt-4o",
        "provider": {
            "litellm": {
                "name": "LiteLLM",
                "api": "openai",
                "options": { "baseURL": "https://hub.example/v1/", "apiKey": "sk-x" },
                "models": { "gpt-4o": { "name": "GPT-4o" } }
            },
            "anthropic": {
                "api": "anthropic",
                "options": { "baseURL": "https://api.anthropic.com/v1", "apiKey": "sk-ant" },
                "models": { "claude-sonnet-4-6": {} }
            }
        }
    }"#;

    #[test]
    fn parses_sample_config() {
        let cfg = parse(SAMPLE);
        assert_eq!(cfg.model.as_deref(), Some("litellm/gpt-4o"));
        let lite = &cfg.provider["litellm"];
        assert_eq!(lite.base_url(), "https://hub.example/v1");
        assert_eq!(lite.api_key(), "sk-x");
        assert_eq!(lite.models["gpt-4o"].name.as_deref(), Some("GPT-4o"));
        // The legacy "api" field in SAMPLE is tolerated (ignored): older
        // config files keep parsing after the protocol switch was removed.
        let anth = &cfg.provider["anthropic"];
        assert_eq!(anth.base_url(), "https://api.anthropic.com/v1");
    }

    #[test]
    fn base_url_defaults_to_openai_endpoint() {
        let cfg = parse(r#"{"provider":{"p":{}}}"#);
        assert_eq!(cfg.provider["p"].base_url(), "https://api.openai.com/v1");
    }

    #[test]
    fn substitute_env_replaces_vars() {
        std::env::set_var("APG_TEST_SUB", "secret");
        assert_eq!(substitute_env("{env:APG_TEST_SUB}"), "secret");
        assert_eq!(substitute_env("a {env:APG_TEST_SUB} b"), "a secret b");
        assert_eq!(substitute_env("{env:APG_TEST_UNSET_VAR}"), "");
        assert_eq!(substitute_env("{env:NOPE"), "{env:NOPE");
        assert_eq!(substitute_env("plain"), "plain");
    }

    #[test]
    fn resolve_with_provider_prefix() {
        let cfg = parse(SAMPLE);
        let (id, _, model) = resolve_model(&cfg, "litellm/gpt-4o").unwrap();
        assert_eq!(id, "litellm");
        assert_eq!(model, "gpt-4o");
    }

    #[test]
    fn resolve_keeps_slashes_in_model_id() {
        let cfg = parse(SAMPLE);
        let (id, _, model) = resolve_model(&cfg, "litellm/qwen/qwen3-32b").unwrap();
        assert_eq!(id, "litellm");
        assert_eq!(model, "qwen/qwen3-32b");
    }

    #[test]
    fn resolve_empty_falls_back_to_default_model() {
        let cfg = parse(SAMPLE);
        let (id, _, model) = resolve_model(&cfg, "").unwrap();
        assert_eq!(id, "litellm");
        assert_eq!(model, "gpt-4o");
    }

    #[test]
    fn resolve_bare_id_finds_declaring_provider() {
        let cfg = parse(SAMPLE);
        let (id, _, model) = resolve_model(&cfg, "claude-sonnet-4-6").unwrap();
        assert_eq!(id, "anthropic");
        assert_eq!(model, "claude-sonnet-4-6");
    }

    #[test]
    fn resolve_bare_id_uses_single_provider() {
        let cfg = parse(
            r#"{"provider":{"only":{"options":{"baseURL":"http://x/v1"}}}}"#,
        );
        let (id, _, model) = resolve_model(&cfg, "some-model").unwrap();
        assert_eq!(id, "only");
        assert_eq!(model, "some-model");
    }

    #[test]
    fn resolve_unknown_is_error() {
        let cfg = parse(SAMPLE);
        assert!(resolve_model(&cfg, "nope-model").is_err());
        let empty = AppConfig::default();
        assert!(resolve_model(&empty, "").is_err());
    }
}
