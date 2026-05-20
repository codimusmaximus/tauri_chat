import { LazyStore } from "@tauri-apps/plugin-store";

const store = new LazyStore("settings.json");

const KEY_API = "anthropic_api_key";
const KEY_MODEL = "model";
const KEY_SYSTEM = "system_prompt";

export const DEFAULT_MODEL = "claude-sonnet-4-6";

export const MODELS = [
  { id: "claude-opus-4-7", label: "Claude Opus 4.7" },
  { id: "claude-sonnet-4-6", label: "Claude Sonnet 4.6" },
  { id: "claude-haiku-4-5-20251001", label: "Claude Haiku 4.5" },
] as const;

export type Settings = {
  apiKey: string;
  model: string;
  systemPrompt: string;
};

export async function loadSettings(): Promise<Settings> {
  const [apiKey, model, systemPrompt] = await Promise.all([
    store.get<string>(KEY_API),
    store.get<string>(KEY_MODEL),
    store.get<string>(KEY_SYSTEM),
  ]);
  return {
    apiKey: apiKey ?? "",
    model: model ?? DEFAULT_MODEL,
    systemPrompt: systemPrompt ?? "",
  };
}

export async function saveSettings(s: Settings): Promise<void> {
  await Promise.all([
    store.set(KEY_API, s.apiKey),
    store.set(KEY_MODEL, s.model),
    store.set(KEY_SYSTEM, s.systemPrompt),
  ]);
  await store.save();
}
