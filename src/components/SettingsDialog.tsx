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
  DEFAULT_MODEL,
  MODELS,
  THINKING_BUDGETS,
  loadSettings,
  saveSettings,
  type Settings,
} from "@/lib/settings";

type Props = {
  open: boolean;
  onClose: () => void;
};

const EMPTY: Settings = {
  apiKey: "",
  model: DEFAULT_MODEL,
  systemPrompt: "",
  thinkingBudget: null,
};

export function SettingsDialog({ open, onClose }: Props) {
  const [settings, setSettings] = useState<Settings>(EMPTY);
  const [loaded, setLoaded] = useState(false);
  const [saving, setSaving] = useState(false);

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
            Stored locally on this device via tauri-plugin-store. Nothing is sent anywhere except api.anthropic.com.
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

          <Field label="Model">
            <select
              value={settings.model}
              onChange={(e) => update("model", e.target.value)}
              className="w-full rounded-md border bg-background px-3 py-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {MODELS.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </select>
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
