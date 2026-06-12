import { useEffect, useState } from "react";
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
  THINKING_BUDGETS,
  loadSettings,
  saveSettings,
  type Settings,
} from "@/lib/settings";
import {
  availableModels,
  getConfig,
  type ConfigInfo,
  type ModelOption,
} from "@/lib/models";

type Props = {
  open: boolean;
  onClose: () => void;
};

const EMPTY: Settings = {
  model: "",
  systemPrompt: "",
  thinkingBudget: null,
  toolDisplay: "expanded",
};

export function SettingsDialog({ open, onClose }: Props) {
  const [settings, setSettings] = useState<Settings>(EMPTY);
  const [loaded, setLoaded] = useState(false);
  const [saving, setSaving] = useState(false);
  const [config, setConfig] = useState<ConfigInfo | null>(null);
  const [models, setModels] = useState<ModelOption[] | null>(null);
  const [modelsError, setModelsError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoaded(false);
    loadSettings().then((s) => {
      if (cancelled) return;
      setSettings(s);
      setLoaded(true);
    });
    // Force-refresh so edits to ai-playground.json show up on reopen.
    getConfig(true)
      .then((c) => {
        if (!cancelled) setConfig(c);
      })
      .catch((err: unknown) => {
        if (!cancelled)
          setModelsError(err instanceof Error ? err.message : String(err));
      });
    availableModels(true)
      .then((m) => {
        if (cancelled) return;
        setModels(m);
        setModelsError(null);
      })
      .catch((err: unknown) => {
        if (!cancelled)
          setModelsError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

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

  const configDefaultLabel = config?.defaultModel
    ? `Config default (${config.defaultModel})`
    : "Config default";

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Settings</DialogTitle>
          <DialogDescription>
            Providers, models and API keys are configured in <code>ai-playground.json</code>
            {config?.path ? (
              <>
                {" "}
                (loaded from <code>{config.path}</code>)
              </>
            ) : (
              <> (none found — using .env defaults)</>
            )}
            . Edits to that file apply without restarting.
          </DialogDescription>
        </DialogHeader>

        <div className={cn("flex flex-col gap-4", !loaded && "opacity-50")}>
          {config && (
            <div className="rounded-md border px-3 py-2 text-xs text-muted-foreground">
              {config.providers.length === 0 ? (
                <>
                  No providers configured. Create <code>ai-playground.json</code> with a{" "}
                  <code>provider</code> block (see <code>ai-playground.json.example</code>), or set{" "}
                  <code>LITELLM_API_BASE</code> / <code>LITELLM_API_KEY</code> in <code>.env</code>.
                </>
              ) : (
                config.providers.map((p) => (
                  <div key={p.id} className="flex items-center gap-2">
                    <span className="font-medium text-foreground">{p.name}</span>
                    <span>
                      {p.models.length > 0
                        ? `${p.models.length} model${p.models.length === 1 ? "" : "s"}`
                        : "models from endpoint"}
                    </span>
                    {!p.hasKey && <span className="text-destructive">no API key</span>}
                  </div>
                ))
              )}
            </div>
          )}

          <Field label="Default model">
            <select
              value={settings.model}
              onChange={(e) => update("model", e.target.value)}
              className="w-full rounded-md border bg-background px-3 py-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <option value="">{configDefaultLabel}</option>
              {/* Keep the currently saved value selectable even if the config
                  doesn't list it (e.g. model was removed from the proxy). */}
              {settings.model &&
                models !== null &&
                !models.some((m) => m.id === settings.model) && (
                  <option value={settings.model}>{settings.model} (saved)</option>
                )}
              {(models ?? []).map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </select>
            {models === null && !modelsError && (
              <span className="text-xs text-muted-foreground">Loading models…</span>
            )}
            {modelsError && (
              <span className="text-xs text-destructive">
                Could not load models: {modelsError}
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
              Sent as an extended-thinking budget; models that manage their own reasoning ignore
              it. Each thread has its own toggle in the composer that overrides this default.
            </span>
          </Field>

          <Field label="Tool call display">
            <select
              value={settings.toolDisplay}
              onChange={(e) =>
                update("toolDisplay", e.target.value as Settings["toolDisplay"])
              }
              className="w-full rounded-md border bg-background px-3 py-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <option value="expanded">Expanded (full code and output)</option>
              <option value="collapsed">
                Collapsed (one-line summary{config?.smallModel ? ` via ${config.smallModel}` : ""})
              </option>
            </select>
            <span className="text-xs text-muted-foreground">
              {config?.smallModel
                ? `Collapsed summaries are written by the config's small_model (${config.smallModel}).`
                : "Set \"small_model\" in ai-playground.json to get AI-written summaries; without it, collapsed cards show a mechanical one-liner."}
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
