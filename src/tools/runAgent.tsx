import { useSyncExternalStore } from "react";
import {
  makeAssistantTool,
  makeAssistantToolUI,
} from "@assistant-ui/react";
import { Bot } from "lucide-react";

import { getConfig } from "@/lib/models";
import {
  clearAgentProgress,
  getAgentProgress,
  renderItemTask,
  runSubAgent,
  setAgentProgress,
  subscribeAgentProgress,
} from "@/lib/subAgent";
import * as ws from "@/lib/workspace";

type Args = {
  task: string;
  items?: string[];
  model?: string;
  output_file?: string;
  max_turns?: number;
};

type ItemResult = { item: string; ok: boolean; summary: string };

type Result = {
  run_id: string;
  model: string;
  items_total: number;
  items_failed: number;
  files_added: string[];
  files_modified: string[];
  output_file?: string;
  /** Single-run final text (possibly truncated, see output_path). */
  text?: string;
  /** Where the full text landed when it was too large to return. */
  output_path?: string;
  results?: ItemResult[];
};

const MAX_ITEMS = 200;
const RETURN_CAP = 6_000;
const ITEM_SUMMARY_CAP = 600;

const PARAMETERS = {
  type: "object",
  properties: {
    task: {
      type: "string",
      description:
        "Instruction for the sub-agent. With `items`, use the {{item}} placeholder, e.g. 'Review {{item}} and append findings to /derived/review.md'. Be explicit about where output files go.",
    },
    items: {
      type: "array",
      items: { type: "string" },
      description:
        "Optional work list — the agent runs once per item (sequentially, isolated runs): file paths, CSV rows, names. Build the list first (list_files / run_python).",
    },
    model: {
      type: "string",
      description:
        "Model as provider/model-id. Defaults to the config's small_model. Use a bigger model only when items need real reasoning.",
    },
    output_file: {
      type: "string",
      description:
        "Collect mode: append every run's final text to this workspace file (with an '## <item>' header) instead of returning the texts. Use for large outputs you'll parse afterwards.",
    },
    max_turns: {
      type: "integer",
      description: "Tool-loop turns per run (default 12, max 25).",
    },
  },
  required: ["task"],
  additionalProperties: false,
} as const;

export const RunAgentTool = makeAssistantTool<Args, Result>({
  type: "frontend",
  toolName: "run_agent",
  description:
    "Delegate work to a sub-agent: a cheap-model agent with its own tool loop (list/read/write/append files, run_python with an isolated namespace). " +
    "Its transcript never enters your context — only its final message returns, so use it for bulk or context-heavy work: per-file review, per-row extraction, summarizing many documents. " +
    "Pass `items` to map the task over a list ({{item}} placeholder). For large outputs, have it write workspace files (or set `output_file` to collect per-item results) and return only a completion summary. " +
    "Results report which files the run added/modified. Sub-agents are weaker than you: give precise, self-contained instructions.",
  parameters: PARAMETERS as never,
  execute: async ({ task, items, model, output_file, max_turns }, ctx) => {
    const cfg = await getConfig();
    const resolvedModel = model || cfg.smallModel || cfg.defaultModel || "";
    if (!resolvedModel) throw new Error("no model available (set small_model in config)");
    const signal = (ctx as { abortSignal?: AbortSignal } | undefined)?.abortSignal;
    const progressKey =
      (ctx as { toolCallId?: string } | undefined)?.toolCallId ?? "run_agent";
    const runId = crypto.randomUUID().slice(0, 8);

    const before = ws.snapshot();
    const list = items?.slice(0, MAX_ITEMS);
    const result: Result = {
      run_id: runId,
      model: resolvedModel,
      items_total: list?.length ?? 1,
      items_failed: 0,
      files_added: [],
      files_modified: [],
      output_file: output_file ? ws.normalizePath(output_file) : undefined,
    };

    try {
      if (!list) {
        setAgentProgress(progressKey, { total: 1, done: 0, current: null, failed: 0 });
        const run = await runSubAgent({
          task,
          model: resolvedModel,
          runId,
          maxTurns: max_turns,
          signal,
        });
        if (run.text.length > RETURN_CAP) {
          const path = `/agents/${runId}.md`;
          ws.writeFile(path, run.text);
          result.output_path = path;
          result.text = `${run.text.slice(0, RETURN_CAP)}\n…(full text in ${path})`;
        } else {
          result.text = run.text;
        }
        setAgentProgress(progressKey, { total: 1, done: 1, current: null, failed: 0 });
      } else {
        const results: ItemResult[] = [];
        for (let i = 0; i < list.length; i++) {
          if (signal?.aborted) throw new DOMException("aborted", "AbortError");
          const item = list[i]!;
          setAgentProgress(progressKey, {
            total: list.length,
            done: i,
            current: item,
            failed: result.items_failed,
          });
          try {
            const run = await runSubAgent({
              task: renderItemTask(task, item),
              model: resolvedModel,
              runId: `${runId}-${i}`,
              maxTurns: max_turns,
              signal,
            });
            if (result.output_file) {
              const prev = ws.exists(result.output_file)
                ? ws.readFile(result.output_file)
                : "";
              ws.writeFile(result.output_file, `${prev}\n## ${item}\n\n${run.text}\n`);
              results.push({ item, ok: true, summary: run.text.slice(0, 200) });
            } else {
              results.push({ item, ok: true, summary: run.text.slice(0, ITEM_SUMMARY_CAP) });
            }
          } catch (err) {
            if ((err as { name?: string })?.name === "AbortError") throw err;
            result.items_failed++;
            results.push({
              item,
              ok: false,
              summary: err instanceof Error ? err.message : String(err),
            });
          }
        }
        result.results = results;
        setAgentProgress(progressKey, {
          total: list.length,
          done: list.length,
          current: null,
          failed: result.items_failed,
        });
      }
    } finally {
      // Leave the final progress visible briefly is nice-to-have; simplest is
      // to clear — the card switches to the result line anyway.
      clearAgentProgress(progressKey);
    }

    const diff = ws.diffSnapshot(before, ws.snapshot());
    result.files_added = diff.added;
    result.files_modified = diff.modified;
    return result;
  },
});

function useAgentProgress(key: string) {
  return useSyncExternalStore(subscribeAgentProgress, () => getAgentProgress(key));
}

export const RunAgentToolUI = makeAssistantToolUI<Args, Result>({
  toolName: "run_agent",
  render: ({ toolCallId, args, result, isError, status }) => {
    const progress = useAgentProgress(toolCallId);
    const running = status.type === "running";
    const taskLine = (args?.task ?? "").split("\n")[0] ?? "";

    return (
      <div className="my-2 rounded-lg border bg-card text-card-foreground">
        <div className="flex items-center gap-2 px-3 py-2 text-xs">
          <Bot className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="shrink-0 font-medium">agent</span>
          <span className="min-w-0 flex-1 truncate text-muted-foreground" title={args?.task}>
            {taskLine}
          </span>
          {running && progress && (
            <span className="shrink-0 tabular-nums text-muted-foreground">
              {progress.total > 1
                ? `${progress.done}/${progress.total}${progress.failed ? ` · ${progress.failed} failed` : ""}`
                : "working…"}
            </span>
          )}
          {running && !progress && (
            <span className="shrink-0 text-[10px] uppercase tracking-wide text-amber-500">
              starting
            </span>
          )}
          {!running && !isError && result && (
            <span className="shrink-0 text-muted-foreground">
              {result.items_total > 1
                ? `${result.items_total - result.items_failed}/${result.items_total} ok`
                : "done"}
              {result.files_added.length > 0 &&
                ` · ${result.files_added.length} file${result.files_added.length === 1 ? "" : "s"}`}
            </span>
          )}
        </div>
        {running && progress?.current && (
          <div className="truncate border-t px-3 py-1 font-mono text-[10px] text-muted-foreground">
            {progress.current}
          </div>
        )}
        {!running && !isError && result?.text && (
          <div className="max-h-40 overflow-auto whitespace-pre-wrap border-t px-3 py-2 text-xs text-muted-foreground">
            {result.text}
          </div>
        )}
        {isError && (
          <pre className="border-t bg-destructive/10 px-3 py-2 text-xs whitespace-pre-wrap text-destructive">
            {typeof result === "string" ? result : JSON.stringify(result)}
          </pre>
        )}
      </div>
    );
  },
});
