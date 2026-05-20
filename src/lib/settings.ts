import { LazyStore } from "@tauri-apps/plugin-store";

const store = new LazyStore("settings.json");

const KEY_API = "anthropic_api_key";
const KEY_MODEL = "model";
const KEY_SYSTEM = "system_prompt";
const KEY_THINKING_BUDGET = "thinking_budget";

export const DEFAULT_MODEL = "claude-sonnet-4-6";

export const MODELS = [
  { id: "claude-opus-4-7", label: "Claude Opus 4.7" },
  { id: "claude-sonnet-4-6", label: "Claude Sonnet 4.6" },
  { id: "claude-haiku-4-5-20251001", label: "Claude Haiku 4.5" },
] as const;

// Extended-thinking budget options. `null` disables thinking entirely.
// The Rust backend bumps max_tokens to `budget + 4096` so the model has
// room to actually answer after thinking.
export const THINKING_BUDGETS = [
  { value: null, label: "Off" },
  { value: 4000, label: "4k tokens" },
  { value: 8000, label: "8k tokens" },
  { value: 16000, label: "16k tokens" },
] as const;

export type Settings = {
  apiKey: string;
  model: string;
  systemPrompt: string;
  thinkingBudget: number | null;
};

export async function loadSettings(): Promise<Settings> {
  const [apiKey, model, systemPrompt, thinkingBudget] = await Promise.all([
    store.get<string>(KEY_API),
    store.get<string>(KEY_MODEL),
    store.get<string>(KEY_SYSTEM),
    store.get<number | null>(KEY_THINKING_BUDGET),
  ]);
  return {
    apiKey: apiKey ?? "",
    model: model ?? DEFAULT_MODEL,
    systemPrompt: systemPrompt ?? "",
    thinkingBudget: thinkingBudget ?? null,
  };
}

export async function saveSettings(s: Settings): Promise<void> {
  await Promise.all([
    store.set(KEY_API, s.apiKey),
    store.set(KEY_MODEL, s.model),
    store.set(KEY_SYSTEM, s.systemPrompt),
    store.set(KEY_THINKING_BUDGET, s.thinkingBudget),
  ]);
  await store.save();
}
