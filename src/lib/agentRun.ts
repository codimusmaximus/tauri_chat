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
            task: renderItemTask(args.task, item),
            model,
            runId: `${runId}-${i}`,
            maxTurns: args.max_turns,
            signal,
            system: overrides?.system,
            images: imagesForItem(item),
            onActivity: (note) =>
              setAgentProgress(progressKey, {
                total: list.length,
                done: i,
                current: item,
                failed: result.items_failed,
                note,
              }),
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
          // Systematic failure (bad model, missing capability): bail after
          // two identical-looking failures instead of burning the whole list.
          if (results.length >= 2 && results.every((r) => !r.ok)) {
            results.push({
              item: "(remaining items skipped)",
              ok: false,
              summary: "first runs all failed — fix the task/model and retry",
            });
            break;
          }
        }
      }
      result.results = results;
    }
  } finally {
    clearAgentProgress(progressKey);
  }

  const diff = ws.diffSnapshot(before, ws.snapshot());
  result.files_added = diff.added;
  result.files_modified = diff.modified;
  return result;
}
