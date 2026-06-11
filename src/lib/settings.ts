import { LazyStore } from "@tauri-apps/plugin-store";

const store = new LazyStore("settings.json");

const KEY_MODEL = "model";
const KEY_SYSTEM = "system_prompt";
const KEY_THINKING_BUDGET = "thinking_budget";

// Extended-thinking budget options. `null` disables thinking entirely.
// Only applies to providers speaking the Anthropic protocol; OpenAI-style
// endpoints (LiteLLM chat completions) manage reasoning themselves.
export const THINKING_BUDGETS = [
  { value: null, label: "Off" },
  { value: 4000, label: "4k tokens" },
  { value: 8000, label: "8k tokens" },
  { value: 16000, label: "16k tokens" },
] as const;

export type Settings = {
  // Model reference as "provider/model-id" (matching ai-playground.json). Empty
  // string = use the config file's default `model`.
  model: string;
  systemPrompt: string;
  thinkingBudget: number | null;
};

// Providers, models and credentials live in ai-playground.json (see src-tauri/src/
// config.rs), not here — this store only keeps per-user UI preferences.
export async function loadSettings(): Promise<Settings> {
  const [model, systemPrompt, thinkingBudget] = await Promise.all([
    store.get<string>(KEY_MODEL),
    store.get<string>(KEY_SYSTEM),
    store.get<number | null>(KEY_THINKING_BUDGET),
  ]);
  return {
    model: model ?? "",
    systemPrompt: systemPrompt ?? "",
    thinkingBudget: thinkingBudget ?? null,
  };
}

export async function saveSettings(s: Settings): Promise<void> {
  await Promise.all([
    store.set(KEY_MODEL, s.model),
    store.set(KEY_SYSTEM, s.systemPrompt),
    store.set(KEY_THINKING_BUDGET, s.thinkingBudget),
  ]);
  await store.save();
}
