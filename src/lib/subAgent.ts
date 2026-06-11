// Sub-agent engine: a classical tools-in-a-loop LLM agent the main model
// delegates to via the run_agent tool. Runs on a cheap model (config
// small_model by default), gets its own workspace toolset and an isolated
// Python namespace, and — crucially — its transcript never enters the main
// conversation. Only the final text (or files it wrote) comes back.

import { invoke, Channel } from "@tauri-apps/api/core";

import { runPython } from "./pyodide";
import * as ws from "./workspace";

// --- Wire shapes (mirror chatAdapter's Rust bridge) -------------------------

type StreamEvent =
  | { kind: "textDelta"; text: string }
  | { kind: "toolUseStart"; id: string; name: string }
  | { kind: "toolUseInputDelta"; id: string; partialJson: string }
  | { kind: "toolUseStop"; id: string }
  | { kind: "error"; message: string }
  | { kind: "done"; stopReason: string }
  | { kind: string; [k: string]: unknown };

type Block =
  | { type: "text"; text: string }
  | { type: "image"; source: { type: "base64"; media_type: string; data: string } }
  | { type: "tool_use"; id: string; name: string; input: unknown }
  | { type: "tool_result"; tool_use_id: string; content: string; is_error?: true };

export type ImageAttachment = { mediaType: string; data: string };

type WireMessage = { role: "user" | "assistant"; content: Block[] };

// --- Sub-agent toolset -------------------------------------------------------
// Self-contained: defs + executors. Deliberately smaller than the main
// agent's surface — enough to read, compute, and materialize results.

const TOOL_DEFS = [
  {
    name: "list_files",
    description: "List workspace files (path, size, mime).",
    input_schema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "read_file",
    description:
      "Read a text file. Optional 1-based inclusive start_line/end_line for big files.",
    input_schema: {
      type: "object",
      properties: {
        path: { type: "string" },
        start_line: { type: "integer" },
        end_line: { type: "integer" },
      },
      required: ["path"],
      additionalProperties: false,
    },
  },
  {
    name: "write_file",
    description: "Create or overwrite a text file in the workspace.",
    input_schema: {
      type: "object",
      properties: { path: { type: "string" }, content: { type: "string" } },
      required: ["path", "content"],
      additionalProperties: false,
    },
  },
  {
    name: "append_file",
    description:
      "Append text to a file (created if missing). Use for accumulating results across steps.",
    input_schema: {
      type: "object",
      properties: { path: { type: "string" }, content: { type: "string" } },
      required: ["path", "content"],
      additionalProperties: false,
    },
  },
  {
    name: "run_python",
    description:
      "Execute Python (pandas/numpy/matplotlib/pyyaml/openpyxl, sqlite3; cwd = workspace root). Print what you need back. Your namespace is isolated and persists across your own calls only.",
    input_schema: {
      type: "object",
      properties: { code: { type: "string" } },
      required: ["code"],
      additionalProperties: false,
    },
  },
];

const READ_CAP = 50_000;
const RESULT_CAP = 20_000;

// Models often invent a "/workspace/" prefix; tolerate it instead of letting
// every run waste turns discovering the real layout.
function resolvePath(input: string): string {
  const norm = ws.normalizePath(input);
  if (ws.exists(norm)) return norm;
  const stripped = norm.replace(/^\/workspace(?=\/)/, "");
  if (stripped !== norm && ws.exists(stripped)) return stripped;
  return norm;
}

function resolveExistingPath(input: string): string {
  const norm = resolvePath(input);
  if (ws.exists(norm)) return norm;
  const base = (norm.split("/").pop() ?? "").toLowerCase();
  const hits = ws
    .listFiles()
    .map((f) => f.path)
    .filter((x) => (x.split("/").pop() ?? "").toLowerCase() === base)
    .slice(0, 3);
  throw new Error(
    `No such file: ${norm}.` +
      (hits.length
        ? ` Did you mean: ${hits.join(", ")}?`
        : " Call list_files to see what exists."),
  );
}

// Pyodide is a single shared runtime with a workspace-sync round-trip per
// call — concurrent sub-agents must take turns with Python.
let pyLock: Promise<unknown> = Promise.resolve();
function withPyLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = pyLock.then(fn, fn);
  pyLock = run.catch(() => {});
  return run;
}

async function executeTool(
  name: string,
  input: Record<string, unknown>,
  runId: string,
  signal?: AbortSignal,
): Promise<string> {
  switch (name) {
    case "list_files": {
      const files = ws
        .listFiles()
        .slice(0, 500)
        .map((f) => `${f.path}\t${f.size}\t${f.mimeType}`);
      return files.join("\n") || "(workspace empty)";
    }
    case "read_file": {
      const text = ws.readFile(resolveExistingPath(String(input.path)), {
        startLine: input.start_line as number | undefined,
        endLine: input.end_line as number | undefined,
      });
      return text.length > READ_CAP ? `${text.slice(0, READ_CAP)}\n…(truncated)` : text;
    }
    case "write_file": {
      const r = ws.writeFile(resolvePath(String(input.path)), String(input.content ?? ""));
      return JSON.stringify(r);
    }
    case "append_file": {
      const path = resolvePath(String(input.path));
      const prev = ws.exists(path) ? ws.readFile(path) : "";
      const r = ws.writeFile(path, prev + String(input.content ?? ""));
      return JSON.stringify(r);
    }
    case "run_python": {
      // Isolated namespace per sub-agent run; never touches chat namespaces.
      // Serialized across concurrent agents (shared Pyodide).
      const res = await withPyLock(() =>
        runPython(String(input.code), signal, `agent:${runId}`),
      );
      return JSON.stringify({
        stdout: res.stdout.slice(0, RESULT_CAP),
        stderr: res.stderr.slice(0, 4000),
        figures: res.figures.length,
        files: res.files,
        namespace: res.namespace,
      });
    }
    default:
      throw new Error(`unknown tool "${name}"`);
  }
}

// --- One turn against the model ----------------------------------------------

type TurnOutcome = {
  text: string;
  toolUses: { id: string; name: string; argsText: string }[];
  stopReason: string;
};

const TURN_TIMEOUT_MS = 180_000;

async function streamTurn(
  model: string,
  system: string,
  messages: WireMessage[],
  withTools: boolean,
  signal?: AbortSignal,
): Promise<TurnOutcome> {
  const channel = new Channel<StreamEvent>();
  const streamId = `agent-${crypto.randomUUID()}`;

  let text = "";
  const toolUses: { id: string; name: string; argsText: string }[] = [];
  let stopReason = "end_turn";

  const done = new Promise<void>((resolve, reject) => {
    channel.onmessage = (event) => {
      if (event.kind === "textDelta") {
        text += (event as { text: string }).text;
      } else if (event.kind === "toolUseStart") {
        const e = event as { id: string; name: string };
        toolUses.push({ id: e.id, name: e.name, argsText: "" });
      } else if (event.kind === "toolUseInputDelta") {
        const e = event as { id: string; partialJson: string };
        const t = toolUses.find((x) => x.id === e.id);
        if (t) t.argsText += e.partialJson;
      } else if (event.kind === "error") {
        reject(new Error((event as { message: string }).message));
      } else if (event.kind === "done") {
        stopReason = (event as { stopReason: string }).stopReason;
        resolve();
      }
    };
  });

  // A stuck upstream stream must not hang the whole run: race the work
  // against a hard per-turn timeout and the abort signal, and tell Rust to
  // drop the connection in both cases.
  let abortReject: ((err: unknown) => void) | null = null;
  const abortedP = new Promise<never>((_, reject) => {
    abortReject = reject;
  });
  const onAbort = () => {
    invoke("chat_cancel", { streamId }).catch(() => {});
    abortReject?.(new DOMException("aborted", "AbortError"));
  };
  signal?.addEventListener("abort", onAbort, { once: true });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutP = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      invoke("chat_cancel", { streamId }).catch(() => {});
      reject(new Error(`sub-agent turn timed out after ${TURN_TIMEOUT_MS / 1000}s`));
    }, TURN_TIMEOUT_MS);
  });
  try {
    const work = (async () => {
      await invoke<void>("chat_stream", {
        model,
        system,
        messages,
        tools: withTools ? TOOL_DEFS : null,
        thinkingBudget: undefined,
        streamId,
        onEvent: channel,
      });
      await done;
    })();
    await Promise.race([work, timeoutP, abortedP]);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
  if (signal?.aborted) throw new DOMException("aborted", "AbortError");
  return { text, toolUses, stopReason };
}

// --- The loop ------------------------------------------------------------------

const BASE_CONTRACT =
  "You are a focused sub-agent executing one task inside a data workspace. " +
  "Work autonomously — never ask questions; make reasonable assumptions. " +
  "Use the tools to read inputs and compute. Large outputs go to workspace files " +
  "(write_file / append_file / run_python), exactly where the task says. " +
  "Your FINAL message is returned verbatim to the orchestrating agent: make it a " +
  "concise result or completion summary (what was produced, where), not a narration.";

export type SubAgentRun = {
  text: string;
  turns: number;
  toolCalls: number;
};

export async function runSubAgent(opts: {
  task: string;
  model: string;
  runId: string;
  maxTurns?: number;
  signal?: AbortSignal;
  /** Defined-agent body — prepended to the base sub-agent contract. */
  system?: string;
  /** Images attached to the initial message (vision models only). */
  images?: ImageAttachment[];
  /** Live activity notes ("turn 2/12", "run_python…") for progress UIs. */
  onActivity?: (note: string) => void;
}): Promise<SubAgentRun> {
  const { task, model, runId, signal } = opts;
  const maxTurns = Math.min(opts.maxTurns ?? 12, 25);
  // One-shot mode: a single turn can't usefully execute tools (there'd be no
  // turn left to use the results), so don't offer them — prompt + attachments
  // in, answer out. Much faster for describe/classify tasks.
  const oneShot = maxTurns === 1;
  const system = opts.system ? `${opts.system}\n\n${BASE_CONTRACT}` : BASE_CONTRACT;
  const firstContent: Block[] = [{ type: "text", text: task }];
  for (const img of opts.images ?? []) {
    firstContent.push({
      type: "image",
      source: { type: "base64", media_type: img.mediaType, data: img.data },
    });
  }
  const messages: WireMessage[] = [{ role: "user", content: firstContent }];

  let toolCalls = 0;
  for (let turn = 1; turn <= maxTurns; turn++) {
    if (signal?.aborted) throw new DOMException("aborted", "AbortError");
    opts.onActivity?.(
      oneShot
        ? `calling ${model.split("/").pop()}`
        : `turn ${turn}/${maxTurns} — calling ${model.split("/").pop()}`,
    );
    const outcome = await streamTurn(model, system, messages, !oneShot, signal);

    if (outcome.stopReason !== "tool_use" || outcome.toolUses.length === 0) {
      return { text: outcome.text.trim(), turns: turn, toolCalls };
    }

    const assistantBlocks: Block[] = [];
    if (outcome.text) assistantBlocks.push({ type: "text", text: outcome.text });
    const resultBlocks: Block[] = [];
    for (const t of outcome.toolUses) {
      let input: Record<string, unknown> = {};
      try {
        input = t.argsText ? (JSON.parse(t.argsText) as Record<string, unknown>) : {};
      } catch {
        // leave empty — executor will fail with a useful message
      }
      assistantBlocks.push({ type: "tool_use", id: t.id, name: t.name, input });
      toolCalls++;
      opts.onActivity?.(`turn ${turn}/${maxTurns} — ${t.name}`);
      try {
        const content = await executeTool(t.name, input, runId, signal);
        resultBlocks.push({ type: "tool_result", tool_use_id: t.id, content });
      } catch (err) {
        resultBlocks.push({
          type: "tool_result",
          tool_use_id: t.id,
          content: err instanceof Error ? err.message : String(err),
          is_error: true,
        });
      }
    }
    messages.push({ role: "assistant", content: assistantBlocks });
    messages.push({ role: "user", content: resultBlocks });
  }
  return {
    text: "(sub-agent hit its turn limit before finishing)",
    turns: maxTurns,
    toolCalls,
  };
}

// --- Templating + progress (used by the run_agent tool & its card) ------------

/** Insert an item into the task: replaces {{item}}, or appends a labeled
 * line when no placeholder is present. */
export function renderItemTask(task: string, item: string): string {
  return task.includes("{{item}}")
    ? task.split("{{item}}").join(item)
    : `${task}\n\nItem: ${item}`;
}

export type AgentProgress = {
  total: number;
  done: number;
  current: string | null;
  failed: number;
  /** What the engine is doing right now ("turn 2/12 — run_python"). */
  note?: string | null;
};

const progress = new Map<string, AgentProgress>();
const progressSubs = new Set<() => void>();

export function setAgentProgress(key: string, p: AgentProgress): void {
  progress.set(key, p);
  for (const cb of progressSubs) cb();
}

export function clearAgentProgress(key: string): void {
  progress.delete(key);
  for (const cb of progressSubs) cb();
}

export function getAgentProgress(key: string): AgentProgress | undefined {
  return progress.get(key);
}

export function subscribeAgentProgress(cb: () => void): () => void {
  progressSubs.add(cb);
  return () => {
    progressSubs.delete(cb);
  };
}
