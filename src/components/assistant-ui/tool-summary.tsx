// One-line "what happened" for collapsed tool calls. Asks the config's
// small_model via lib/toolSummary.ts; falls back to the caller-provided
// mechanical description when no small model is configured.

import { useEffect, useState } from "react";

import { summarizeToolCall } from "@/lib/toolSummary";
import { cn } from "@/lib/utils";

export function useToolCallSummary(opts: {
  enabled: boolean;
  toolCallId: string;
  toolName: string;
  args: unknown;
  result: unknown;
  isError?: boolean;
}): { summary: string | null; pending: boolean } {
  const { enabled, toolCallId, toolName, args, result, isError } = opts;
  const done = result !== undefined;
  const [summary, setSummary] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  useEffect(() => {
    if (!enabled || !done) return;
    let cancelled = false;
    setPending(true);
    summarizeToolCall(toolCallId, toolName, args, result, isError)
      .then((s) => {
        if (cancelled) return;
        setSummary(s);
        setPending(false);
      })
      .catch(() => {
        if (!cancelled) setPending(false);
      });
    return () => {
      cancelled = true;
    };
  }, [enabled, done, toolCallId, toolName, isError]);

  return { summary, pending };
}

export function ToolSummaryLine({
  summary,
  pending,
  fallback,
  className,
}: {
  summary: string | null;
  pending: boolean;
  /** Mechanical description shown when no AI summary is available. */
  fallback: string;
  className?: string;
}) {
  const text = summary ?? (pending ? "summarizing…" : fallback);
  return (
    <div
      className={cn(
        "truncate text-xs text-muted-foreground",
        pending && !summary && "animate-pulse",
        className,
      )}
      title={text}
    >
      {text}
    </div>
  );
}
