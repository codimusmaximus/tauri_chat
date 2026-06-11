// Shared execution for sub-agent tool calls — used by the generic run_agent
// tool and by every defined agent (agent_<slug>) registered from
// /agents/*.md. One implementation: model resolution, per-item mapping,
// image auto-attach for vision, large-output handling, progress reporting,
// workspace diff.

import { availableModels, getConfig } from "./models";
import {
  clearAgentProgress,
  renderItemTask,
  runSubAgent,
  setAgentProgress,
  type ImageAttachment,
} from "./subAgent";
import * as ws from "./workspace";

export type AgentTaskArgs = {
  task: string;
  items?: string[];
  model?: string;
  output_file?: string;
  max_turns?: number;
};

export type ItemResult = { item: string; ok: boolean; summary: string };

export type AgentRunResult = {
  run_id: string;
  agent: string;
  model: string;
  items_total: number;
  items_failed: number;
  files_added: string[];
  files_modified: string[];
  output_file?: string;
  text?: string;
  /** Where an oversized single-run return spilled to. */
  output_path?: string;
  results?: ItemResult[];
};

const MAX_ITEMS = 200;
const CONCURRENCY = 3;
const RETURN_CAP = 6_000;
const ITEM_SUMMARY_CAP = 600;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const SPILL_DIR = "/derived/agents";

function toBase64(data: Uint8Array): string {
  let bin = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < data.length; i += CHUNK) {
    bin += String.fromCharCode(...data.subarray(i, i + CHUNK));
  }
  return btoa(bin);
}

/** When a work item is a workspace image path, attach the actual bytes so
 * vision models can see it. Non-image items return []. */
export function imagesForItem(item: string): ImageAttachment[] {
  try {
    if (!ws.exists(item)) return [];
    const mime = ws.inferMime(item);
    if (!mime.startsWith("image/")) return [];
    const bytes = ws.getBytes(item);
    if (!bytes || bytes.byteLength > MAX_IMAGE_BYTES) return [];
    return [{ mediaType: mime, data: toBase64(bytes) }];
  } catch {
    return [];
  }
}

export async function executeAgentTask(
  args: AgentTaskArgs,
  ctx: unknown,
  overrides?: { system?: string; model?: string; agentName?: string },
): Promise<AgentRunResult> {
  const cfg = await getConfig();
  let model =
    args.model || overrides?.model || cfg.smallModel || cfg.defaultModel || "";
  if (!model) throw new Error("no model available (set small_model in config)");
  // The orchestrator may pass any model name — validate against what the
  // config actually offers and return a pick-from list on a miss, so one
  // failed call (not N item failures) is enough to self-correct.
  const options = (await availableModels().catch(() => [])).map((o) => o.id);
  if (options.length > 0 && !options.includes(model)) {
    const bareMatches = options.filter(
      (id) => id.split("/").slice(1).join("/") === model,
    );
    if (bareMatches.length === 1) {
      model = bareMatches[0]!;
    } else {
      throw new Error(
        `Model "${model}" is not available. Pick from: ${options.join(", ")}` +
          (cfg.smallModel ? ` (default: ${cfg.smallModel})` : ""),
      );
    }
  }
  const signal = (ctx as { abortSignal?: AbortSignal } | undefined)?.abortSignal;
  const progressKey =
    (ctx as { toolCallId?: string } | undefined)?.toolCallId ?? "agent-run";
  const runId = crypto.randomUUID().slice(0, 8);

  const before = ws.snapshot();
  const list = args.items?.slice(0, MAX_ITEMS);
  const result: AgentRunResult = {
    run_id: runId,
    agent: overrides?.agentName ?? "ad-hoc",
    model,
    items_total: list?.length ?? 1,
    items_failed: 0,
    files_added: [],
    files_modified: [],
    output_file: args.output_file ? ws.normalizePath(args.output_file) : undefined,
  };

  try {
    if (!list) {
      setAgentProgress(progressKey, { total: 1, done: 0, current: null, failed: 0 });
      const run = await runSubAgent({
        task: args.task,
        model,
        runId,
        maxTurns: args.max_turns,
        signal,
        system: overrides?.system,
        onActivity: (note) =>
          setAgentProgress(progressKey, {
            total: 1,
            done: 0,
            current: null,
            failed: 0,
            note,
          }),
      });
      if (run.text.length > RETURN_CAP) {
        const path = `${SPILL_DIR}/${runId}.md`;
        ws.writeFile(path, run.text);
        result.output_path = path;
        result.text = `${run.text.slice(0, RETURN_CAP)}\n…(full text in ${path})`;
      } else {
        result.text = run.text;
      }
    } else {
      // Items run with limited parallelism (Python calls serialize on a
      // shared lock inside the engine). Results land in item order; the
      // collect-file is written once at the end so sections stay ordered.
      const results: (ItemResult | undefined)[] = new Array(list.length);
      const texts: (string | null)[] = new Array(list.length).fill(null);
      let nextIdx = 0;
      let completed = 0;
      let okCount = 0;
      let bail = false;

      const updateProgress = (current: string | null, note?: string | null) =>
        setAgentProgress(progressKey, {
          total: list.length,
          done: completed,
          current,
          failed: result.items_failed,
          note,
        });

      const worker = async () => {
        for (;;) {
          const i = nextIdx++;
          if (i >= list.length || bail) return;
          if (signal?.aborted) throw new DOMException("aborted", "AbortError");
          const item = list[i]!;
          updateProgress(item);
          try {
            const run = await runSubAgent({
              task: renderItemTask(args.task, item),
              model,
              runId: `${runId}-${i}`,
              maxTurns: args.max_turns,
              signal,
              system: overrides?.system,
              images: imagesForItem(item),
              onActivity: (note) => updateProgress(item, note),
            });
            texts[i] = run.text;
            okCount++;
            results[i] = {
              item,
              ok: true,
              summary: run.text.slice(0, result.output_file ? 200 : ITEM_SUMMARY_CAP),
            };
          } catch (err) {
            if ((err as { name?: string })?.name === "AbortError") throw err;
            result.items_failed++;
            results[i] = {
              item,
              ok: false,
              summary: err instanceof Error ? err.message : String(err),
            };
            // Systematic failure (bad model, missing capability): stop
            // pulling new items instead of burning the whole list.
            if (okCount === 0 && result.items_failed >= 3) bail = true;
          } finally {
            completed++;
            updateProgress(null);
          }
        }
      };

      const width = Math.min(CONCURRENCY, list.length);
      await Promise.all(Array.from({ length: width }, worker));

      if (result.output_file) {
        const prev = ws.exists(result.output_file)
          ? ws.readFile(result.output_file)
          : "";
        const sections = list
          .map((item, i) =>
            texts[i] === null ? null : `\n## ${item}\n\n${texts[i]}\n`,
          )
          .filter(Boolean)
          .join("");
        if (sections) ws.writeFile(result.output_file, prev + sections);
      }
      const finalResults = results.filter(Boolean) as ItemResult[];
      if (bail) {
        finalResults.push({
          item: "(remaining items skipped)",
          ok: false,
          summary: "first runs all failed — fix the task/model and retry",
        });
      }
      result.results = finalResults;
    }
  } finally {
    clearAgentProgress(progressKey);
  }

  const diff = ws.diffSnapshot(before, ws.snapshot());
  result.files_added = diff.added;
  result.files_modified = diff.modified;
  return result;
}
