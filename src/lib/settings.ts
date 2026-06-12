import { useSyncExternalStore } from "react";
import { LazyStore } from "@tauri-apps/plugin-store";

const store = new LazyStore("settings.json");

const KEY_MODEL = "model";
const KEY_SYSTEM = "system_prompt";
const KEY_THINKING_BUDGET = "thinking_budget";
const KEY_TOOL_DISPLAY = "tool_display";

/** How tool calls render in the chat: full detail, or a one-line card
 * (summarized by the config's `small_model` when set). */
export type ToolDisplay = "expanded" | "collapsed";

// Extended-thinking budget options. `null` disables thinking entirely.
// Sent as a `thinking` budget on the chat-completions request (LiteLLM
// forwards it to models that support it); reasoning models that manage
// their own budget ignore it.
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
  toolDisplay: ToolDisplay;
};

// Providers, models and credentials live in ai-playground.json (see src-tauri/src/
// config.rs), not here — this store only keeps per-user UI preferences.
export async function loadSettings(): Promise<Settings> {
  const [model, systemPrompt, thinkingBudget, toolDisplay] = await Promise.all([
    store.get<string>(KEY_MODEL),
    store.get<string>(KEY_SYSTEM),
    store.get<number | null>(KEY_THINKING_BUDGET),
    store.get<ToolDisplay>(KEY_TOOL_DISPLAY),
  ]);
  const settings: Settings = {
    model: model ?? "",
    systemPrompt: systemPrompt ?? "",
    thinkingBudget: thinkingBudget ?? null,
    toolDisplay: toolDisplay === "collapsed" ? "collapsed" : "expanded",
  };
  cacheToolDisplay(settings.toolDisplay);
  return settings;
}

export async function saveSettings(s: Settings): Promise<void> {
  cacheToolDisplay(s.toolDisplay);
  await Promise.all([
    store.set(KEY_MODEL, s.model),
    store.set(KEY_SYSTEM, s.systemPrompt),
    store.set(KEY_THINKING_BUDGET, s.thinkingBudget),
    store.set(KEY_TOOL_DISPLAY, s.toolDisplay),
  ]);
  await store.save();
}

// --- Sync access to toolDisplay for tool-card renderers ---------------------
// Tool UIs render constantly during streaming; they need the preference
// synchronously. Cached on load/save, subscribable for re-render.

let toolDisplayCache: ToolDisplay = "expanded";
let toolDisplayLoaded = false;
const toolDisplaySubs = new Set<() => void>();

function cacheToolDisplay(v: ToolDisplay) {
  toolDisplayLoaded = true;
  if (v === toolDisplayCache) return;
  toolDisplayCache = v;
  for (const cb of toolDisplaySubs) cb();
}

export function useToolDisplay(): ToolDisplay {
  return useSyncExternalStore(
    (cb) => {
      toolDisplaySubs.add(cb);
      if (!toolDisplayLoaded) {
        toolDisplayLoaded = true; // one load attempt only
        loadSettings().catch(() => {});
      }
      return () => {
        toolDisplaySubs.delete(cb);
      };
    },
    () => toolDisplayCache,
  );
}
