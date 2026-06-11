// The sub-agent invocation card. Deliberately distinct from ordinary tool
// cards (accent border, SUB-AGENT label, model shown, live progress) — when
// the model delegates, the user should see it immediately and unmistakably.

import { useEffect, useState, useSyncExternalStore } from "react";
import { Bot, CheckCircle2, ChevronDown, ChevronRight, XCircle } from "lucide-react";

import type { AgentRunResult, AgentTaskArgs } from "@/lib/agentRun";
import { subscribePyodideStatus, type PyodideStatus } from "@/lib/pyodide";
import { getAgentProgress, subscribeAgentProgress } from "@/lib/subAgent";
import { cn } from "@/lib/utils";

function useAgentProgress(key: string) {
  return useSyncExternalStore(subscribeAgentProgress, () => getAgentProgress(key));
}

/** Pyodide's first boot downloads ~100MB of packages — without surfacing it,
 * a sub-agent's first run_python looks like a hang. */
function usePyodideLoading(): string | null {
  const [status, setStatus] = useState<PyodideStatus>({ state: "idle" });
  useEffect(() => subscribePyodideStatus(setStatus), []);
  return status.state === "loading" ? status.stage : null;
}

export function AgentCard({
  agentName,
  model,
  toolCallId,
  args,
  result,
  isError,
  running,
}: {
  agentName: string;
  model?: string;
  toolCallId: string;
  args?: AgentTaskArgs;
  result?: AgentRunResult | string;
  isError?: boolean;
  running: boolean;
}) {
  const progress = useAgentProgress(toolCallId);
  const pyodideStage = usePyodideLoading();
  const [showDetails, setShowDetails] = useState(false);
  const taskLine = (args?.task ?? "").split("\n")[0] ?? "";
  const res = typeof result === "object" && result !== null ? result : undefined;

  return (
    <div className="my-2 overflow-hidden rounded-lg border border-l-4 border-l-primary bg-primary/[0.03]">
      <div className="flex items-center gap-2 px-3 py-2 text-xs">
        <Bot className={cn("size-4 shrink-0 text-primary", running && "animate-pulse")} />
        <span className="shrink-0 rounded bg-primary/10 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-primary">
          sub-agent
        </span>
        <span className="shrink-0 font-medium">{agentName}</span>
        <span className="min-w-0 flex-1 truncate text-muted-foreground" title={args?.task}>
          {taskLine}
        </span>
        {running && (
          <span className="shrink-0 tabular-nums text-muted-foreground">
            {progress && progress.total > 1
              ? `${progress.done}/${progress.total}${progress.failed ? ` · ${progress.failed} failed` : ""}`
              : "working…"}
          </span>
        )}
        {!running && !isError && res && (
          <span className="flex shrink-0 items-center gap-1 text-muted-foreground">
            {res.items_failed > 0 ? (
              <XCircle className="size-3.5 text-destructive" />
            ) : (
              <CheckCircle2 className="size-3.5 text-green-600" />
            )}
            {res.items_total > 1
              ? `${res.items_total - res.items_failed}/${res.items_total}`
              : "done"}
          </span>
        )}
      </div>

      <div className="border-t px-3 py-1 text-[10px] text-muted-foreground">
        model: <span className="font-mono">{res?.model ?? model ?? "small_model"}</span>
        {res?.output_file && (
          <>
            {" · collects to "}
            <span className="font-mono">{res.output_file}</span>
          </>
        )}
      </div>

      {running && (progress?.current || progress?.note || pyodideStage) && (
        <div className="border-t px-3 py-1 font-mono text-[10px] text-muted-foreground">
          {progress?.current && <div className="truncate">▸ {progress.current}</div>}
          {progress?.note && (
            <div className="truncate animate-pulse">{progress.note}</div>
          )}
          {pyodideStage && (
            <div className="truncate text-amber-600">python runtime: {pyodideStage}</div>
          )}
        </div>
      )}

      {!running && !isError && res?.text && (
        <div className="max-h-40 overflow-auto whitespace-pre-wrap border-t px-3 py-2 text-xs">
          {res.text}
        </div>
      )}

      {!running && !isError && res && (res.files_added.length > 0 || res.files_modified.length > 0) && (
        <div className="flex flex-wrap gap-1 border-t px-3 py-1.5">
          {[...res.files_added, ...res.files_modified].slice(0, 12).map((p) => (
            <span key={p} className="rounded border bg-card px-1.5 py-0.5 font-mono text-[10px]">
              {p}
            </span>
          ))}
        </div>
      )}

      {!running && !isError && res?.results && res.results.length > 0 && (
        <div className="border-t">
          <button
            type="button"
            onClick={() => setShowDetails((v) => !v)}
            className="flex w-full items-center gap-1 px-3 py-1.5 text-[11px] text-muted-foreground hover:bg-muted/40"
          >
            {showDetails ? (
              <ChevronDown className="size-3" />
            ) : (
              <ChevronRight className="size-3" />
            )}
            per-item results ({res.results.length})
          </button>
          {showDetails && (
            <div className="max-h-56 overflow-auto px-3 pb-2">
              {res.results.map((r) => (
                <div key={r.item} className="flex gap-2 py-0.5 text-[11px]">
                  {r.ok ? (
                    <CheckCircle2 className="mt-0.5 size-3 shrink-0 text-green-600" />
                  ) : (
                    <XCircle className="mt-0.5 size-3 shrink-0 text-destructive" />
                  )}
                  <span className="shrink-0 font-mono">{r.item}</span>
                  <span className="min-w-0 truncate text-muted-foreground">{r.summary}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {isError && (
        <pre className="border-t bg-destructive/10 px-3 py-2 text-xs whitespace-pre-wrap text-destructive">
          {typeof result === "string" ? result : JSON.stringify(result)}
        </pre>
      )}
    </div>
  );
}
