import { useEffect, useState } from "react";
import { CheckIcon, ChevronDownIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { loadSettings } from "@/lib/settings";
import {
  availableModels,
  getConfig,
  labelForModel,
  type ModelOption,
} from "@/lib/models";
import { setProjectModel, useCurrentProjectModel } from "@/lib/projects";
import { cn } from "@/lib/utils";

/**
 * Composer dropdown that picks the model for the current PROJECT.
 *
 * - No project model set → the Settings default (which itself falls back to
 *   the ai-playground.json default `model`).
 * - Picking a model persists it on the project (projects.json) — every chat
 *   in the project uses it, and it survives restarts. "Default" clears it.
 * - The list comes from ai-playground.json; providers without declared models are
 *   asked live via their /models endpoint (e.g. the LiteLLM hub).
 */
export function ModelPicker() {
  const override = useCurrentProjectModel();
  const [open, setOpen] = useState(false);
  const [globalDefault, setGlobalDefault] = useState<string>("");
  const [models, setModels] = useState<ModelOption[] | null>(null);

  // Re-read the Settings default whenever the popover opens, so a change in
  // the Settings dialog is reflected without a reload. Settings "" means
  // "use the config default" — resolve it for display.
  useEffect(() => {
    let cancelled = false;
    Promise.all([loadSettings(), getConfig()]).then(([s, cfg]) => {
      if (!cancelled) setGlobalDefault(s.model || cfg.defaultModel || "");
    });
    return () => {
      cancelled = true;
    };
  }, [open]);

  useEffect(() => {
    if (!open || models !== null) return;
    let cancelled = false;
    availableModels().then((opts) => {
      if (!cancelled) setModels(opts);
    });
    return () => {
      cancelled = true;
    };
  }, [open, models]);

  const effective = override ?? globalDefault;

  // Keep the effective model selectable even if the config doesn't list it.
  const options =
    models && effective && !models.some((m) => m.id === effective)
      ? [{ id: effective, label: labelForModel(effective, models) }, ...models]
      : models;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className={cn(
              "h-8 max-w-48 gap-1 rounded-full px-2.5 text-xs font-normal text-muted-foreground",
              override !== undefined && "text-primary ring-1 ring-primary/40",
            )}
            aria-label={`Model: ${labelForModel(effective, models)}`}
          />
        }
      >
        <span className="truncate">{labelForModel(effective, models)}</span>
        <ChevronDownIcon className="size-3 shrink-0" />
      </PopoverTrigger>
      <PopoverContent align="start" side="top" className="max-h-72 w-64 overflow-y-auto p-1">
        <ModelItem
          label={`Default (${labelForModel(globalDefault, models)})`}
          selected={override === undefined}
          onSelect={() => {
            setProjectModel(undefined);
            setOpen(false);
          }}
        />
        <div className="my-1 h-px bg-border" />
        {options === null ? (
          <div className="px-2 py-1.5 text-xs text-muted-foreground">
            Loading models…
          </div>
        ) : options.length === 0 ? (
          <div className="px-2 py-1.5 text-xs text-muted-foreground">
            No models configured — add providers to ai-playground.json.
          </div>
        ) : (
          options.map((m) => (
            <ModelItem
              key={m.id}
              label={m.label}
              selected={override === m.id}
              onSelect={() => {
                setProjectModel(m.id);
                setOpen(false);
              }}
            />
          ))
        )}
      </PopoverContent>
    </Popover>
  );
}

function ModelItem({
  label,
  selected,
  onSelect,
}: {
  label: string;
  selected: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onSelect}
      className={cn(
        "flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-xs hover:bg-accent hover:text-accent-foreground",
        selected && "font-medium",
      )}
    >
      <CheckIcon
        className={cn("size-3 shrink-0", selected ? "opacity-100" : "opacity-0")}
      />
      <span className="truncate">{label}</span>
    </button>
  );
}
