import { invoke, Channel } from "@tauri-apps/api/core";
import type {
  ChatModelAdapter,
  ChatModelRunOptions,
  ChatModelRunResult,
  ReasoningMessagePart,
  ThreadAssistantMessagePart,
  ToolCallMessagePart,
  Tool,
} from "@assistant-ui/react";
import { parsePartialJsonObject } from "assistant-stream/utils";

import { getThreadThinkingBudget } from "./thinking";
import { getThreadModel } from "./models";
import { loadSettings } from "./settings";
import { setRunActive } from "@/workspace/state";
import {
  extractSystem,
  parseArgsSafely,
  toRustMessages,
  type ContentBlock,
  type RustMessage,
} from "./messages";

const MAX_TURNS = 20;

const FIGURE_REF_INSTRUCTIONS =
  "When the `run_python` tool returns figures, you can embed them inline in your reply with markdown image references:\n\n" +
  "    ![alt text](attachment://figure/N)\n\n" +
  "where N is a 0-based index that counts figures across all `run_python` calls in this conversation, in the order they were produced. " +
  "If the first run_python call produced 2 figures and the second produced 1, then N=0 and N=1 refer to the first call's figures and N=2 refers to the second call's figure. " +
  "Do not use toolCallIds in the reference — just the integer index.";

const NAMESPACE_INSTRUCTIONS =
  "The Python interpreter keeps a persistent namespace for this thread: variables, imports, and `def`/`class` definitions stay alive across every `run_python` call. " +
  "Do NOT re-import pandas or re-load the same CSV on each call — once `df = pd.read_csv('sales.csv')` has run, just refer to `df` next time. " +
  "Each tool result includes a `namespace` summary listing variables that were `added`, `changed`, or `removed` by that call (with type, and shape/columns/len when relevant). " +
  "Use it as your authoritative view of what's currently defined — there is no separate inspect tool. " +
  "Preinstalled packages: numpy, pandas, matplotlib (Agg backend), scipy, scikit-learn (`sklearn`), networkx (`nx`), openpyxl, xlsxwriter, xlrd — so `pd.read_excel('report.xlsx')` and `df.to_excel('out.xlsx')` work out of the box (multi-sheet via `pd.ExcelFile` / `pd.ExcelWriter`). " +
  "Standard library: `sqlite3` is available (CPython stdlib). To persist a SQLite database across calls (and across sessions), connect to a file in the workspace, e.g. `sqlite3.connect('data.db')` — the cwd is the workspace root, so the .db file shows up alongside your other files and is saved to disk for this chat. " +
  "If you need a clean slate, just `del` the variables you no longer want, or open a new chat thread (each thread has its own isolated namespace).";

const WORKSPACE_INSTRUCTIONS =
  "You have a project workspace — a flat namespace of files identified by paths like `/sales.csv`. " +
  "Files persist to disk and are shared by every chat in the current project: what another chat in this project wrote is visible here, and your files outlive this conversation. " +
  "Each project's workspace is isolated from other projects'. " +
  "The `run_python` tool's working directory IS the workspace root, so `pd.read_csv('sales.csv')` and `fig.savefig('plot.png')` just work. " +
  "Uploaded user files land in the workspace at the path shown in the upload notification.\n\n" +
  "**Working principles:**\n" +
  "  1. **Prefer pipelines over file sprawl.** Chain transformations in `run_python` using the persistent namespace; don't write intermediate files between steps. A workspace with `source.csv → cleaned.csv → report.html` beats one littered with step1.csv…step7.csv.\n" +
  "  2. **Materialize re-runnably.** When a derived file is worth keeping, also save the code that produced it to `/pipelines/<name>.py` (a complete script: reads sources, writes outputs). Anyone — including future you — must be able to regenerate every derived file from sources by re-running the pipeline.\n" +
  "  3. **Keep a worklog.** Maintain `/notes/Worklog.md`: a dated bullet per significant step — what was done, why, which files came out of it (link them with [[notes]] and `workspace:` links). Update it as you finish steps, not as a chore at the end.\n" +
  "  4. **Sources are immutable.** Never modify uploaded/original data in place. Treat source files as read-only and write outputs to new folders (`/derived/`, `/reports/`, `/notes/`, `/pipelines/`), so the original evidence/data always survives and provenance stays obvious.\n\n" +
  "**Skills:** before starting a non-trivial domain task, call `search_skills` with a few keywords. Skills are how-to playbooks (markdown); when one matches, follow it. If the user confirms a workflow worked well and will recur, offer to save it as a skill in `/skills/<name>.md` (frontmatter: name + description, then the steps).\n\n" +
  "**Choosing the right tool — important:**\n" +
  "  • **Python code → always `run_python`.** Never write `.py` files via `write_file` thinking you'll \"run them later\" — there is no separate execution step, and the persistent per-thread namespace already keeps your functions, imports, and variables alive across calls. If you want to reuse a helper later, just `def` it in run_python; it stays available.\n" +
  "  • `write_file` is for **non-code artifacts**: a README, a JSON config, a CSV, an HTML/markdown report — things the user will read or download, not run.\n" +
  "  • For computation, transformation, plotting, or data work → `run_python` (faster, has state).\n" +
  "  • For quick reads/edits of existing text files → the file CRUD tools below.\n\n" +
  "File CRUD tools:\n" +
  "  • `list_files()` — show everything in the workspace with sizes and mime types. Call this first if you don't already know what's available.\n" +
  "  • `read_file({ path, start_line?, end_line? })` — read text. start_line/end_line are 1-based inclusive; use them for huge files to avoid blowing context.\n" +
  "  • `write_file({ path, content })` — create or overwrite a text file (see tool-choice rules above; not for Python you intend to execute). For binary data use `run_python`.\n" +
  "  • `delete_file({ path })` — remove a file.\n" +
  "  • `update_file_regex({ path, pattern, replacement, flags? })` — JS regex substitution (supports $1, $&, $<name>). Default flags 'g'.\n" +
  "  • `update_file_lines({ path, start_line, end_line, replacement })` — replace lines [start_line..end_line] (1-based inclusive) with replacement text.\n\n" +
  "After every run_python call you'll see which files were added / modified / removed — both file-tool writes and Pyodide writes go to the same place and persist the same way.\n\n" +
  "To surface workspace files to the user in your reply, embed them in markdown:\n" +
  "  • `[Download sales.csv](attachment://file/sales.csv)` — renders as a download button\n" +
  "  • `![chart](attachment://file/plot.png)` — renders the image inline\n" +
  "  • `![sales](attachment://table/sales.csv)` — renders the CSV inline as a styled table. Add `?max_rows=N` to cap how many rows are shown, e.g. `attachment://table/sales.csv?max_rows=50`. This is the cheapest way to surface tabular data — prefer it over a `show_table` tool call when you already know the file exists.\n" +
  "Use forward-slash paths matching what `list_files` returns. Prefer descriptive link text.\n\n" +
  "**The workspace panel** — a side panel next to the chat where the user views workspace files (tables with sort/filter, markdown notes, HTML artifacts, text, images, hex for binaries). Both you and the user control what it shows: your display tools open it; the user clicks files, links, and cards. If the user is navigating it themselves, your opens may be deferred to a card in the chat instead of switching their view — that's expected, don't retry.\n" +
  "  • `[the cleaned data](workspace:/cleaned.csv)` in your replies renders as a button that opens that file in the panel. Use it whenever you mention a workspace file the user might want to look at.\n\n" +
  "**Display conventions — pick the standard format for the shape of the content:**\n" +
  "  1. **Tabular data → CSV + `show_table`.** That's THE table view: sortable, filterable, handles huge files. Never hand-build HTML tables for raw data, never paste big tables into chat text.\n" +
  "  2. **Reports & dashboards → `show_html` fragments.** Fragments inherit the app's report stylesheet — use its structure instead of inventing your own: `<h1>` + `<p class=\"subtitle\">`, `<h2>` sections, plain `<table>` (pre-styled; `class=\"num\"` right-aligns), `<div class=\"kpi-grid\">` with `.kpi` boxes (`.value`/`.label`) for headline numbers, `.card`, `.grid-2`, `.badge`, `.muted`, `.good/.bad/.warn`. Add <script> only when you need charts/interactivity.\n" +
  "  3. **Knowledge & entity networks → markdown notes with wikilinks (Obsidian-style).** Write one note per entity/topic to `/notes/<Name>.md` via `write_file`, linking related notes inline with `[[Other Name]]` (or `[[Other Name|display text]]`). The panel renders notes with clickable links and automatic backlinks ('Linked from'), so the network emerges from the links — no special graph format needed. Use for investigations (one note per person/phone/chat/event), codebase maps, research subjects. Keep notes short and factual; put tabular evidence in CSVs and link to them with `[label](workspace:/file.csv)`.\n" +
  "     **Visual graph:** `open_in_panel({path: 'notes/<any>.md', viewer: 'graph'})` renders the whole notes network (force layout, click a node to open the note). For computed graphs (e.g. a contact graph from call records), build with networkx and write `json.dump(nx.node_link_data(G), open('<name>.graph.json','w'))` — `.graph.json` files open in the graph viewer automatically.\n\n" +
  "Display tools (they don't change files, they just *show* things to the user):\n" +
  "  • `show_table({ path, max_rows? })` — open a workspace CSV in the panel's table viewer (sortable, filterable, full row count). A compact card appears in the chat; the tool result echoes a small row sample for your context.\n" +
  "  • `show_chat({ path, role_col, content_col, name_col?, pov?, max_rows? })` — render a CSV of conversation rows as chat bubbles. With two participants, the first distinct role goes on the left and the other on the right. With three or more participants, each one gets a distinct bubble color and the user gets a 'viewing as' selector; pass `pov` to pre-select whose perspective (matching a value of `name_col`, or `role_col` if no name column) gets shown on the right. Use for chatlogs, group chats, support tickets, message exports.\n" +
  "  • `show_html({ html, path?, data_paths? })` — save HTML (with optional <script>) as a durable workspace artifact and open it in the panel's sandboxed viewer (no network, no host access; bundle libraries inline). Workspace files named in `data_paths` are embedded as `window.data[path]` (string of UTF-8 contents). Pass `path` to overwrite/iterate on the same artifact.\n" +
  "  • `open_in_panel({ path, viewer? })` — display any existing workspace file: markdown notes (with wikilinks/backlinks), images, text, binaries (hex). Use after writing a note, or to bring any file to the user's attention.\n" +
  "Don't reach for show_html when show_table, show_chat, or a markdown note already fits — they're cheaper and styled to match the app.";

type StreamEvent =
  | { kind: "textDelta"; text: string }
  | { kind: "toolUseStart"; id: string; name: string }
  | { kind: "toolUseInputDelta"; id: string; partialJson: string }
  | { kind: "toolUseStop"; id: string }
  | { kind: "thinkingStart"; index: number }
  | { kind: "thinkingDelta"; index: number; text: string }
  | { kind: "thinkingSignature"; index: number; signature: string }
  | { kind: "thinkingStop"; index: number }
  | { kind: "redactedThinking"; index: number; data: string }
  | { kind: "done"; stopReason?: string }
  | { kind: "error"; message: string };

type ToolDef = {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
};

function toolsForAnthropic(
  tools: Record<string, Tool<any, any>> | undefined,
): ToolDef[] | undefined {
  if (!tools) return undefined;
  const out: ToolDef[] = [];
  for (const [name, t] of Object.entries(tools)) {
    if (t.type === "backend") continue;
    if ((t as { disabled?: boolean }).disabled) continue;
    const schema = (t as { parameters?: unknown }).parameters;
    if (!schema) continue;
    out.push({
      name,
      description: (t as { description?: string }).description ?? "",
      input_schema: schema as Record<string, unknown>,
    });
  }
  return out.length ? out : undefined;
}

// One entry per content block the model emitted, in the order it streamed
// them. Used to round-trip the assistant turn into the next request body,
// where thinking → text → tool_use must stay in the exact original order
// (otherwise Anthropic rejects the request when extended thinking is on).
type BlockRecord =
  | { kind: "text"; text: string }
  | { kind: "toolUse"; toolCallId: string }
  | { kind: "thinking"; text: string; signature: string }
  | { kind: "redactedThinking"; data: string };

type TurnState = {
  textPart: { type: "text"; text: string } | null;
  toolParts: Map<string, ToolCallMessagePart>;
  toolOrder: string[];
  // Thinking blocks keyed by Anthropic content_block index. We can't key by
  // toolCallId because thinking blocks don't have one.
  thinkingParts: Map<number, ReasoningMessagePart>;
  thinkingSignatures: Map<number, string>;
  redactedThinking: Map<number, string>;
  // Source-of-truth order for round-tripping the assistant turn back to the
  // model. Each tool_use / thinking / redacted_thinking gets one entry; text
  // is appended at most once at its first appearance.
  blocks: BlockRecord[];
  stopReason?: string;
};

type TurnIO = {
  // Model reference "provider/model-id"; "" lets the backend use the
  // ai-playground.json default.
  model: string;
  system: string | undefined;
  conversation: RustMessage[];
  tools: ToolDef[] | undefined;
  thinkingBudget: number | null;
  abortSignal: AbortSignal;
};

// Sentinel returned by `next()` when the abort signal fires before a real
// stream event arrives. Lets the outer loop break out of an indefinite wait.
const ABORTED = Symbol("aborted");

async function* streamOneTurn(
  io: TurnIO,
  accumulated: ThreadAssistantMessagePart[],
): AsyncGenerator<ChatModelRunResult, TurnState> {
  const channel = new Channel<StreamEvent>();
  const queue: StreamEvent[] = [];
  let resolveNext: ((e: StreamEvent | typeof ABORTED) => void) | null = null;

  channel.onmessage = (event) => {
    if (resolveNext) {
      const r = resolveNext;
      resolveNext = null;
      r(event);
    } else {
      queue.push(event);
    }
  };

  const next = (): Promise<StreamEvent | typeof ABORTED> =>
    new Promise((resolve) => {
      if (queue.length) return resolve(queue.shift()!);
      if (io.abortSignal.aborted) return resolve(ABORTED);
      resolveNext = resolve;
    });

  const streamId =
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID()
      : `s-${Date.now()}-${Math.random().toString(36).slice(2)}`;

  const onAbort = () => {
    // Wake up a pending next() so the loop can exit promptly.
    if (resolveNext) {
      const r = resolveNext;
      resolveNext = null;
      r(ABORTED);
    }
    // Tell Rust to drop the upstream connection — without this, the Anthropic
    // stream keeps running (and billing) until it naturally completes.
    invoke("chat_cancel", { streamId }).catch(() => {});
  };
  io.abortSignal.addEventListener("abort", onAbort, { once: true });

  console.info(
    "[chat] invoke chat_stream:",
    JSON.stringify(
      {
        messages: io.conversation,
        tools: io.tools?.map((t) => t.name),
      },
      null,
      2,
    ),
  );

  const invokePromise = invoke<void>("chat_stream", {
    model: io.model,
    system: io.system,
    messages: io.conversation,
    tools: io.tools,
    thinkingBudget: io.thinkingBudget ?? undefined,
    streamId,
    onEvent: channel,
  }).catch((err: unknown) => {
    const message = err instanceof Error ? err.message : String(err);
    const errEvent: StreamEvent = { kind: "error", message };
    queue.push(errEvent);
    if (resolveNext) {
      const r = resolveNext;
      resolveNext = null;
      r(errEvent);
    }
  });

  const state: TurnState = {
    textPart: null,
    toolParts: new Map(),
    toolOrder: [],
    thinkingParts: new Map(),
    thinkingSignatures: new Map(),
    redactedThinking: new Map(),
    blocks: [],
  };

  // Yielding helper: emit current accumulated snapshot
  const emit = (): ChatModelRunResult => ({ content: [...accumulated] });

  try {
    while (!io.abortSignal.aborted) {
      const event = await next();
      if (event === ABORTED) break;
      if (event.kind === "textDelta") {
        if (!state.textPart) {
          state.textPart = { type: "text", text: "" };
          accumulated.push(state.textPart);
          state.blocks.push({ kind: "text", text: "" });
        }
        state.textPart.text += event.text;
        // Keep the BlockRecord in sync so the next-turn serialization sees
        // the final text.
        const last = state.blocks[state.blocks.length - 1];
        if (last && last.kind === "text") last.text = state.textPart.text;
        yield emit();
      } else if (event.kind === "toolUseStart") {
        const part: ToolCallMessagePart = {
          type: "tool-call",
          toolCallId: event.id,
          toolName: event.name,
          args: {} as never,
          argsText: "",
        };
        state.toolParts.set(event.id, part);
        state.toolOrder.push(event.id);
        state.blocks.push({ kind: "toolUse", toolCallId: event.id });
        accumulated.push(part);
        yield emit();
      } else if (event.kind === "toolUseInputDelta") {
        const existing = state.toolParts.get(event.id);
        if (existing) {
          const idx = accumulated.indexOf(existing);
          const argsText = existing.argsText + event.partialJson;
          // Parse the partial JSON so `args` carries the in-flight fields
          // (with a metadata symbol the framework uses to drive
          // `useToolArgsStatus`). Without this, tool UIs see `args = {}`
          // until toolUseStop and there's no streaming display.
          const args = (parsePartialJsonObject(argsText) ?? {}) as never;
          // DIAG: remove once streaming is verified end-to-end
          console.info("[chat] toolUseInputDelta", {
            id: event.id,
            argsTextLen: argsText.length,
            argsCodeLen:
              typeof (args as { code?: unknown }).code === "string"
                ? (args as { code: string }).code.length
                : null,
          });
          const updated: ToolCallMessagePart = {
            ...existing,
            args,
            argsText,
          };
          state.toolParts.set(event.id, updated);
          if (idx >= 0) accumulated[idx] = updated;
          yield emit();
        }
      } else if (event.kind === "toolUseStop") {
        const existing = state.toolParts.get(event.id);
        if (existing) {
          const idx = accumulated.indexOf(existing);
          const args = parseArgsSafely(existing.argsText) as never;
          const updated: ToolCallMessagePart = { ...existing, args };
          state.toolParts.set(event.id, updated);
          if (idx >= 0) accumulated[idx] = updated;
          yield emit();
        }
      } else if (event.kind === "thinkingStart") {
        const part: ReasoningMessagePart = { type: "reasoning", text: "" };
        state.thinkingParts.set(event.index, part);
        state.blocks.push({ kind: "thinking", text: "", signature: "" });
        accumulated.push(part);
        yield emit();
      } else if (event.kind === "thinkingDelta") {
        const existing = state.thinkingParts.get(event.index);
        if (existing) {
          const idx = accumulated.indexOf(existing);
          const updated: ReasoningMessagePart = {
            type: "reasoning",
            text: existing.text + event.text,
          };
          state.thinkingParts.set(event.index, updated);
          if (idx >= 0) accumulated[idx] = updated;
          // Update the matching BlockRecord's text in-place. We can't rely on
          // ordering across multiple thinking blocks within one turn, so scan
          // by index — but in practice thinking blocks are at known positions
          // in `blocks`, and we updated the most recent one.
          for (let i = state.blocks.length - 1; i >= 0; i--) {
            const b = state.blocks[i]!;
            if (b.kind === "thinking" && b.text === existing.text) {
              b.text = updated.text;
              break;
            }
          }
          yield emit();
        }
      } else if (event.kind === "thinkingSignature") {
        state.thinkingSignatures.set(event.index, event.signature);
        // Walk back to the most recent thinking block record that's still
        // unsigned and attach the signature.
        for (let i = state.blocks.length - 1; i >= 0; i--) {
          const b = state.blocks[i]!;
          if (b.kind === "thinking" && b.signature === "") {
            b.signature = event.signature;
            break;
          }
        }
      } else if (event.kind === "thinkingStop") {
        // No UI effect; signature_delta already arrived just before.
      } else if (event.kind === "redactedThinking") {
        state.redactedThinking.set(event.index, event.data);
        state.blocks.push({ kind: "redactedThinking", data: event.data });
      } else if (event.kind === "error") {
        throw new Error(event.message);
      } else if (event.kind === "done") {
        state.stopReason = event.stopReason;
        await invokePromise;
        return state;
      }
    }

    // Exited because of abort. Wait for the Rust task to wind down (it gets
    // notified via chat_cancel) so we don't leave a dangling invoke.
    state.stopReason = "cancelled";
    await invokePromise;
    return state;
  } finally {
    io.abortSignal.removeEventListener("abort", onAbort);
  }
}

const baseAdapter: ChatModelAdapter = {
  async *run({
    messages,
    abortSignal,
    context,
  }: ChatModelRunOptions): AsyncGenerator<ChatModelRunResult> {
    const settings = await loadSettings();
    // Per-thread override > global setting. Returning null disables thinking.
    const thinkingBudget = getThreadThinkingBudget(settings.thinkingBudget);
    const model = getThreadModel(settings.model);

    const conversation = toRustMessages(messages);
    const tools = toolsForAnthropic(context.tools);

    const userSystem =
      settings.systemPrompt.trim() ||
      extractSystem(messages) ||
      context.system ||
      "";
    const toolNames = new Set(tools?.map((t) => t.name) ?? []);
    const hasRunPython = toolNames.has("run_python");
    const hasFileTools = toolNames.has("list_files");
    const system =
      [
        hasFileTools ? WORKSPACE_INSTRUCTIONS : null,
        hasRunPython ? NAMESPACE_INSTRUCTIONS : null,
        hasRunPython ? FIGURE_REF_INSTRUCTIONS : null,
        userSystem,
      ]
        .filter(Boolean)
        .join("\n\n") || undefined;

    const accumulated: ThreadAssistantMessagePart[] = [];

    console.info(
      "[chat] start: history=",
      conversation.length,
      "tools=",
      tools?.map((t) => t.name),
    );

    for (let turn = 0; turn < MAX_TURNS; turn++) {
      if (abortSignal.aborted) return;

      console.info("[chat] turn", turn + 1);
      const state = yield* streamOneTurn(
        {
          model,
          system,
          conversation,
          tools,
          thinkingBudget,
          abortSignal,
        },
        accumulated,
      );

      console.info(
        "[chat] turn done, stopReason=",
        state.stopReason,
        "newToolCalls=",
        state.toolOrder.length,
      );

      // Cancel path takes precedence: the user clicked Stop, so don't try to
      // execute any in-flight tool calls — just surface the cancelled status.
      if (abortSignal.aborted || state.stopReason === "cancelled") {
        yield {
          content: [...accumulated],
          status: { type: "incomplete", reason: "cancelled" },
        };
        return;
      }

      // No tool calls this turn: done. Source of truth is whether the model
      // actually emitted tool_use blocks (stop_reason is informational and
      // arrives via a separate event that may not have landed yet).
      if (state.toolOrder.length === 0) {
        yield {
          content: [...accumulated],
          status: { type: "complete", reason: "stop" },
        };
        return;
      }

      // Execute each tool call and patch its result back into accumulated.
      // Preserve block order — Anthropic rejects requests where thinking
      // blocks aren't in their original position relative to text/tool_use
      // within the same assistant turn when extended thinking is enabled.
      const turnAssistantBlocks: ContentBlock[] = [];
      const turnToolResults: ContentBlock[] = [];
      for (const block of state.blocks) {
        if (block.kind === "thinking") {
          // Without a signature, drop the block: an empty signature gets a
          // 400 from Anthropic ("Invalid `signature` in `thinking` block").
          // This can happen if signature_delta was missed for some reason.
          if (block.signature) {
            turnAssistantBlocks.push({
              type: "thinking",
              thinking: block.text,
              signature: block.signature,
            });
          }
        } else if (block.kind === "redactedThinking") {
          turnAssistantBlocks.push({
            type: "redacted_thinking",
            data: block.data,
          });
        } else if (block.kind === "text") {
          if (block.text) {
            turnAssistantBlocks.push({ type: "text", text: block.text });
          }
        } else if (block.kind === "toolUse") {
          const part = state.toolParts.get(block.toolCallId);
          if (!part) continue;
          turnAssistantBlocks.push({
            type: "tool_use",
            id: part.toolCallId,
            name: part.toolName,
            input: part.args ?? {},
          });
        }
      }
      for (const toolCallId of state.toolOrder) {
        const part = state.toolParts.get(toolCallId);
        if (!part) continue;

        const tool = context.tools?.[part.toolName];
        let result: unknown = undefined;
        let isError = false;
        try {
          if (
            !tool ||
            tool.type === "backend" ||
            !("execute" in tool) ||
            !tool.execute
          ) {
            throw new Error(`No executor for tool "${part.toolName}"`);
          }
          console.info("[chat] executing tool", part.toolName, part.args);
          result = await tool.execute(part.args as never, {
            toolCallId: part.toolCallId,
            abortSignal,
          } as never);
        } catch (err) {
          isError = true;
          result = err instanceof Error ? err.message : String(err);
          console.error("[chat] tool execution failed", err);
        }

        const idx = accumulated.indexOf(part);
        const updated: ToolCallMessagePart = {
          ...part,
          result: result as never,
          isError: isError || undefined,
        };
        if (idx >= 0) accumulated[idx] = updated;
        yield { content: [...accumulated] };

        const resultContent =
          typeof result === "string"
            ? result
            : result === undefined
              ? ""
              : JSON.stringify(result);
        turnToolResults.push({
          type: "tool_result",
          tool_use_id: part.toolCallId,
          content: resultContent,
          is_error: isError || undefined,
        });
      }

      // Extend conversation history for the next turn.
      conversation.push({ role: "assistant", content: turnAssistantBlocks });
      conversation.push({ role: "user", content: turnToolResults });
    }

    // Hit MAX_TURNS.
    yield {
      content: [...accumulated],
      status: { type: "incomplete", reason: "length" },
    };
  },
};

// The workspace panel's focus rules need to know whether a run is active
// (LLM opens take the screen during a run unless the user navigated; see
// src/workspace/state.ts). Wrapping keeps the agent loop above untouched.
export const tauriChatAdapter: ChatModelAdapter = {
  async *run(options: ChatModelRunOptions): AsyncGenerator<ChatModelRunResult> {
    setRunActive(true);
    try {
      yield* baseAdapter.run(options) as AsyncGenerator<ChatModelRunResult>;
    } finally {
      setRunActive(false);
    }
  },
};
