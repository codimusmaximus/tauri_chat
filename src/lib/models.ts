// Per-thread model override + the config-driven list of selectable models.
//
// Providers and models are defined in ai-playground.json (loaded by the Rust side;
// see src-tauri/src/config.rs). The global default model lives in Settings
// (`Settings.model`, empty = the config file's default). Each thread can
// override it via the composer's model picker. Like the thinking override
// (see thinking.ts), this is stored in-memory only and resets on reload.

import { useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";

import { getCurrentThreadId, subscribeCurrentThread } from "./thinking";

const overrides = new Map<string, string>();
const subscribers = new Set<() => void>();

function notify() {
  for (const cb of subscribers) cb();
}

export function getThreadModelOverride(): string | undefined {
  const id = getCurrentThreadId();
  if (!id) return undefined;
  return overrides.get(id);
}

export function setThreadModelOverride(model: string | undefined): void {
  const id = getCurrentThreadId();
  if (!id) return;
  if (model === undefined) overrides.delete(id);
  else overrides.set(id, model);
  notify();
}

/**
 * Resolve the effective model for the current thread:
 * per-thread override if set, otherwise the global default. May be "" —
 * the backend then falls back to the config file's default `model`.
 */
export function getThreadModel(globalDefault: string): string {
  return getThreadModelOverride() ?? globalDefault;
}

export function useThreadModelOverride(): string | undefined {
  return useSyncExternalStore(
    (cb) => {
      subscribers.add(cb);
      const unsubThread = subscribeCurrentThread(cb);
      return () => {
        subscribers.delete(cb);
        unsubThread();
      };
    },
    getThreadModelOverride,
  );
}

// --- Config (mirrors the Rust `get_config` command) -----------------------

export type ConfigModel = { id: string; name: string };

export type ProviderInfo = {
  id: string;
  name: string;
  hasKey: boolean;
  models: ConfigModel[];
};

export type LimitsInfo = {
  maxTurns?: number;
  agentMaxTurns?: number;
  agentTurnTimeoutMs?: number;
  agentConcurrency?: number;
  agentMaxItems?: number;
};

export type ConfigInfo = {
  path: string | null;
  defaultModel: string | null;
  /** Cheap model for auxiliary calls (tool-call summaries); null when unset. */
  smallModel: string | null;
  providers: ProviderInfo[];
  /** Agent-loop limit overrides; missing fields = built-in defaults. */
  limits: LimitsInfo;
  /** Extended-thinking budget presets; undefined = built-in defaults. */
  thinkingBudgets?: number[];
  /** UI label overrides (snake_case keys: welcome_title, …). */
  labels: Record<string, string>;
  /** System-prompt fragment overrides from prompts/<name>.md. */
  prompts: Record<string, string>;
};

let configPromise: Promise<ConfigInfo> | null = null;
export function getConfig(force = false): Promise<ConfigInfo> {
  if (force) configPromise = null;
  configPromise ??= invoke<ConfigInfo>("get_config");
  return configPromise;
}

export type ModelOption = {
  /** Full reference passed to the backend: "provider/model-id". */
  id: string;
  label: string;
};

/**
 * Models offered in pickers, from ai-playground.json. Providers that declare no
 * `models` are asked live via their /models endpoint (LiteLLM advertises
 * everything it proxies there). Cached after the first fetch; pass `force`
 * to refresh.
 */
let modelsPromise: Promise<ModelOption[]> | null = null;
export function availableModels(force = false): Promise<ModelOption[]> {
  if (force) modelsPromise = null;
  modelsPromise ??= (async () => {
    const cfg = await getConfig(force);
    const multi = cfg.providers.length > 1;
    const out: ModelOption[] = [];
    for (const p of cfg.providers) {
      let models = p.models;
      if (!models.length) {
        try {
          const ids = await invoke<string[]>("list_provider_models", {
            provider: p.id,
          });
          models = ids.map((id) => ({ id, name: id }));
        } catch (err) {
          console.warn(`[models] list_provider_models(${p.id}) failed`, err);
        }
      }
      for (const m of models) {
        out.push({
          id: `${p.id}/${m.id}`,
          label: multi ? `${m.name} · ${p.name}` : m.name,
        });
      }
    }
    return out;
  })();
  return modelsPromise;
}

/**
 * Display label for a model reference: the config-provided name when known,
 * otherwise the reference with its provider prefix stripped.
 */
export function labelForModel(ref: string, options: ModelOption[] | null): string {
  if (!ref) return "Default";
  const hit = options?.find((o) => o.id === ref);
  if (hit) return hit.label;
  const slash = ref.indexOf("/");
  return slash > 0 ? ref.slice(slash + 1) : ref;
}
