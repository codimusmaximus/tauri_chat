import { invoke, Channel } from "@tauri-apps/api/core";
import type {
  ChatModelAdapter,
  ChatModelRunOptions,
  ChatModelRunResult,
  ThreadAssistantMessagePart,
  ToolCallMessagePart,
  Tool,
} from "@assistant-ui/react";

import { loadSettings } from "./settings";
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

const WORKSPACE_INSTRUCTIONS =
  "You have access to a per-session virtual workspace — a flat namespace of files identified by paths like `/sales.csv`. " +
  "The `run_python` tool's working directory IS the workspace root, so `pd.read_csv('sales.csv')` and `fig.savefig('plot.png')` just work. " +
  "Uploaded user files land in the workspace at the path shown in the upload notification.\n\n" +
  "File CRUD tools (use these for small/quick operations; use run_python for anything computational):\n" +
  "  • `list_files()` — show everything in the workspace with sizes and mime types. Call this first to see what's available.\n" +
  "  • `read_file({ path, start_line?, end_line? })` — read text. start_line/end_line are 1-based inclusive; use them for huge files to avoid blowing context.\n" +
  "  • `write_file({ path, content })` — create or overwrite a text file.\n" +
  "  • `delete_file({ path })` — remove a file.\n" +
  "  • `update_file_regex({ path, pattern, replacement, flags? })` — JS regex substitution (supports $1, $&, $<name>). Default flags 'g'.\n" +
  "  • `update_file_lines({ path, start_line, end_line, replacement })` — replace lines [start_line..end_line] (1-based inclusive) with replacement text.\n\n" +
  "After every run_python call you'll see which files were added / modified / removed.\n\n" +
  "To surface workspace files to the user in your reply, embed them in markdown:\n" +
  "  • `[Download sales.csv](attachment://file/sales.csv)` — renders as a download button\n" +
  "  • `![chart](attachment://file/plot.png)` — renders the image inline\n" +
  "Use forward-slash paths matching what `list_files` returns. Prefer descriptive link text.";

type StreamEvent =
  | { kind: "textDelta"; text: string }
  | { kind: "toolUseStart"; id: string; name: string }
  | { kind: "toolUseInputDelta"; id: string; partialJson: string }
  | { kind: "toolUseStop"; id: string }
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

type TurnState = {
  textPart: { type: "text"; text: string } | null;
  toolParts: Map<string, ToolCallMessagePart>;
  toolOrder: string[];
  stopReason?: string;
};

type TurnIO = {
  apiKey: string;
  model: string;
  system: string | undefined;
  conversation: RustMessage[];
  tools: ToolDef[] | undefined;
  abortSignal: AbortSignal;
};

async function* streamOneTurn(
  io: TurnIO,
  accumulated: ThreadAssistantMessagePart[],
): AsyncGenerator<ChatModelRunResult, TurnState> {
  const channel = new Channel<StreamEvent>();
  const queue: StreamEvent[] = [];
  let resolveNext: ((e: StreamEvent) => void) | null = null;

  channel.onmessage = (event) => {
    if (resolveNext) {
      const r = resolveNext;
      resolveNext = null;
      r(event);
    } else {
      queue.push(event);
    }
  };

  const next = (): Promise<StreamEvent> =>
    new Promise((resolve) => {
      if (queue.length) resolve(queue.shift()!);
      else resolveNext = resolve;
    });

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
    apiKey: io.apiKey,
    model: io.model,
    system: io.system,
    messages: io.conversation,
    tools: io.tools,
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
  };

  // Yielding helper: emit current accumulated snapshot
  const emit = (): ChatModelRunResult => ({ content: [...accumulated] });

  while (!io.abortSignal.aborted) {
    const event = await next();
    if (event.kind === "textDelta") {
      if (!state.textPart) {
        state.textPart = { type: "text", text: "" };
        accumulated.push(state.textPart);
      }
      state.textPart.text += event.text;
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
      accumulated.push(part);
      yield emit();
    } else if (event.kind === "toolUseInputDelta") {
      const existing = state.toolParts.get(event.id);
      if (existing) {
        const idx = accumulated.indexOf(existing);
        const updated: ToolCallMessagePart = {
          ...existing,
          argsText: existing.argsText + event.partialJson,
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
    } else if (event.kind === "error") {
      throw new Error(event.message);
    } else if (event.kind === "done") {
      state.stopReason = event.stopReason;
      await invokePromise;
      return state;
    }
  }

  await invokePromise;
  return state;
}

export const tauriChatAdapter: ChatModelAdapter = {
  async *run({
    messages,
    abortSignal,
    context,
  }: ChatModelRunOptions): AsyncGenerator<ChatModelRunResult> {
    const settings = await loadSettings();
    if (!settings.apiKey) {
      throw new Error("Set your Anthropic API key in Settings first.");
    }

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
          apiKey: settings.apiKey,
          model: settings.model,
          system,
          conversation,
          tools,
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
      const turnAssistantBlocks: ContentBlock[] = [];
      const turnToolResults: ContentBlock[] = [];
      if (state.textPart && state.textPart.text) {
        turnAssistantBlocks.push({ type: "text", text: state.textPart.text });
      }
      for (const toolCallId of state.toolOrder) {
        const part = state.toolParts.get(toolCallId);
        if (!part) continue;
        turnAssistantBlocks.push({
          type: "tool_use",
          id: part.toolCallId,
          name: part.toolName,
          input: part.args ?? {},
        });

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
