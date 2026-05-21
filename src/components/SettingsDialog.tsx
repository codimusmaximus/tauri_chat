import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
  DEFAULT_MODEL,
  MODELS,
  THINKING_BUDGETS,
  loadSettings,
  saveSettings,
  type Settings,
} from "@/lib/settings";

type ModelOption = { id: string; label: string };
const BUILTIN_MODELS: ModelOption[] = MODELS.map((m) => ({ id: m.id, label: m.label }));

type Props = {
  open: boolean;
  onClose: () => void;
};

const EMPTY: Settings = {
  apiKey: "",
  apiBase: "",
  model: DEFAULT_MODEL,
  systemPrompt: "",
  thinkingBudget: null,
};

export function SettingsDialog({ open, onClose }: Props) {
  const [settings, setSettings] = useState<Settings>(EMPTY);
  const [loaded, setLoaded] = useState(false);
  const [saving, setSaving] = useState(false);
  // When apiBase is set, we replace the hardcoded MODELS list with what the
  // proxy advertises at /v1/models. `null` = not fetched / using builtins.
  const [remoteModels, setRemoteModels] = useState<string[] | null>(null);
  const [modelsState, setModelsState] = useState<
    { kind: "idle" } | { kind: "loading" } | { kind: "error"; message: string }
  >({ kind: "idle" });

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoaded(false);
    loadSettings().then((s) => {
      if (cancelled) return;
      setSettings(s);
      setLoaded(true);
    });
    return () => {
      cancelled = true;
    };
  }, [open]);

  // Debounced fetch of /models when the user has both an API base URL and a
  // key. Keeps the dropdown in sync as they paste/edit either field.
  useEffect(() => {
    const base = settings.apiBase.trim();
    const key = settings.apiKey.trim();
    if (!base || !key) {
      setRemoteModels(null);
      setModelsState({ kind: "idle" });
      return;
    }
    let cancelled = false;
    setModelsState({ kind: "loading" });
    const t = setTimeout(() => {
      invoke<string[]>("list_models", { apiBase: base, apiKey: key })
        .then((ids) => {
          if (cancelled) return;
          setRemoteModels(ids);
          setModelsState({ kind: "idle" });
        })
        .catch((err: unknown) => {
          if (cancelled) return;
          setRemoteModels(null);
          setModelsState({
            kind: "error",
            message: err instanceof Error ? err.message : String(err),
          });
        });
    }, 400);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [settings.apiBase, settings.apiKey]);

  const modelOptions: ModelOption[] =
    remoteModels && remoteModels.length > 0
      ? remoteModels.map((id) => ({ id, label: id }))
      : BUILTIN_MODELS;

  const update = <K extends keyof Settings>(key: K, value: Settings[K]) =>
    setSettings((s) => ({ ...s, [key]: value }));

  const onSave = async () => {
    setSaving(true);
    try {
      await saveSettings(settings);
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Settings</DialogTitle>
          <DialogDescription>
            Stored locally on this device via tauri-plugin-store. Requests go to api.anthropic.com by default, or to the API base URL below if set (e.g. a LiteLLM/vLLM Anthropic-format passthrough).
          </DialogDescription>
        </DialogHeader>

        <div className={cn("flex flex-col gap-4", !loaded && "opacity-50")}>
          <Field label="Anthropic API key">
            <input
              type="password"
              autoComplete="off"
              placeholder="sk-ant-…"
              value={settings.apiKey}
              onChange={(e) => update("apiKey", e.target.value)}
              className="w-full rounded-md border bg-background px-3 py-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
          </Field>

          <Field label="API base URL (optional)">
            <input
              type="text"
              autoComplete="off"
              spellCheck={false}
              placeholder="https://api.anthropic.com"
              value={settings.apiBase}
              onChange={(e) => update("apiBase", e.target.value)}
              className="w-full rounded-md border bg-background px-3 py-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
            <span className="text-xs text-muted-foreground">
              Leave empty for Anthropic. To use a local vLLM / LiteLLM proxy, paste its base URL (e.g. <code>https://llm-hub.example/v1</code>); the backend appends <code>/messages</code>. The API key field above is sent as the bearer/x-api-key for that endpoint.
            </span>
          </Field>

          <Field label="Model">
            <select
              value={settings.model}
              onChange={(e) => update("model", e.target.value)}
              className="w-full rounded-md border bg-background px-3 py-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {/* Keep the currently saved value selectable even if the proxy
                  doesn't advertise it (e.g. fetch failed, or model was renamed). */}
              {!modelOptions.some((m) => m.id === settings.model) && settings.model && (
                <option value={settings.model}>{settings.model} (saved)</option>
              )}
              {modelOptions.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </select>
            {modelsState.kind === "loading" && (
              <span className="text-xs text-muted-foreground">Fetching models…</span>
            )}
            {modelsState.kind === "error" && (
              <span className="text-xs text-destructive">
                Could not fetch models: {modelsState.message}
              </span>
            )}
            {remoteModels !== null && modelsState.kind === "idle" && (
              <span className="text-xs text-muted-foreground">
                {remoteModels.length} model{remoteModels.length === 1 ? "" : "s"} from {settings.apiBase}
              </span>
            )}
          </Field>

          <Field label="Extended thinking (default for new threads)">
            <select
              value={settings.thinkingBudget === null ? "off" : String(settings.thinkingBudget)}
              onChange={(e) =>
                update(
                  "thinkingBudget",
                  e.target.value === "off" ? null : Number(e.target.value),
                )
              }
              className="w-full rounded-md border bg-background px-3 py-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {THINKING_BUDGETS.map((b) => (
                <option key={b.label} value={b.value === null ? "off" : String(b.value)}>
                  {b.label}
                </option>
              ))}
            </select>
            <span className="text-xs text-muted-foreground">
              When on, the model reasons before answering. Each thread has its own toggle in the
              composer that overrides this default.
            </span>
          </Field>

          <Field label="System prompt (optional)">
            <textarea
              value={settings.systemPrompt}
              onChange={(e) => update("systemPrompt", e.target.value)}
              placeholder="You are a helpful assistant."
              rows={4}
              className="w-full resize-y rounded-md border bg-background px-3 py-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
          </Field>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={onSave} disabled={!loaded || saving}>
            {saving ? "Saving…" : "Save"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Field({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <label className="flex flex-col gap-1.5">
      <span className="text-sm font-medium">{label}</span>
      {children}
    </label>
  );
}
