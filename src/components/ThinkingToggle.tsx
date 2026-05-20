import { useEffect, useState } from "react";
import { BrainIcon } from "lucide-react";

import { TooltipIconButton } from "@/components/assistant-ui/tooltip-icon-button";
import { loadSettings, THINKING_BUDGETS } from "@/lib/settings";
import {
  setThreadOverride,
  useThreadOverride,
} from "@/lib/thinking";
import { cn } from "@/lib/utils";

/**
 * Composer button that toggles extended thinking for the current thread.
 *
 * - No override set → use Settings default (icon dim/bright matches that).
 * - Click → cycle: default → on (8k) → off → default.
 *   "on" picks the first non-null option from THINKING_BUDGETS to keep this
 *   UI simple; users who want a specific budget can change the global default.
 */
export function ThinkingToggle() {
  const override = useThreadOverride();
  const [globalDefault, setGlobalDefault] = useState<number | null>(null);

  useEffect(() => {
    let cancelled = false;
    loadSettings().then((s) => {
      if (!cancelled) setGlobalDefault(s.thinkingBudget);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const effective = override === undefined ? globalDefault : override;
  const isOn = effective !== null;
  const isOverridden = override !== undefined && override !== globalDefault;

  const defaultOnBudget =
    THINKING_BUDGETS.find((b) => b.value !== null)?.value ?? 8000;

  const cycle = () => {
    // override states: undefined (use default) → explicit on → explicit off → undefined
    if (override === undefined) {
      setThreadOverride(isOn ? null : defaultOnBudget);
    } else if (override !== null) {
      setThreadOverride(null);
    } else {
      setThreadOverride(undefined);
    }
  };

  const tooltip = isOn
    ? `Thinking on (${effective.toLocaleString()} tokens)${isOverridden ? " — overrides Settings" : ""}`
    : "Thinking off";

  return (
    <TooltipIconButton
      tooltip={tooltip}
      side="top"
      type="button"
      variant="ghost"
      className={cn(
        "size-8 rounded-full",
        isOn ? "text-primary" : "text-muted-foreground",
        isOverridden && "ring-1 ring-primary/40",
      )}
      onClick={cycle}
      aria-pressed={isOn}
      aria-label={tooltip}
    >
      <BrainIcon className="size-4" />
    </TooltipIconButton>
  );
}
