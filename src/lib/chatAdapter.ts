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
import { getConfig, getThreadModel } from "./models";
import { getCurrentProjectModel } from "./projects";
import { resolvePrompt } from "./prompts";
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

function toToolDefs(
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
    // Per-thread override (in-memory) > project model (persisted) > Settings
    // default > config default (resolved backend-side when this is "").
    const model = getThreadModel(getCurrentProjectModel() ?? settings.model);

    // System-prompt fragments come from the config when a prompts/<name>.md
    // override exists next to ai-playground.json, else from the built-in
    // defaults (see prompts.ts). getConfig is cached, so this is cheap.
    const config = await getConfig();

    const conversation = toRustMessages(messages);
    const tools = toToolDefs(context.tools);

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
        hasFileTools ? resolvePrompt("workspace", config) : null,
        hasRunPython ? resolvePrompt("python_namespace", config) : null,
        hasRunPython ? resolvePrompt("figure_refs", config) : null,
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
