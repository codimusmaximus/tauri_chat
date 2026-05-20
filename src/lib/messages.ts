import type {
  CompleteAttachment,
  ThreadAssistantMessagePart,
  ThreadMessage,
  ThreadUserMessagePart,
} from "@assistant-ui/react";

export type ContentBlock =
  | { type: "text"; text: string }
  | { type: "tool_use"; id: string; name: string; input: unknown }
  | {
      type: "tool_result";
      tool_use_id: string;
      content: string;
      is_error?: boolean;
    }
  // Extended thinking blocks. Anthropic rejects a thinking block with empty
  // signature, so we only construct these in chatAdapter when we have a
  // signature from the same live stream. They never appear in stored history.
  | { type: "thinking"; thinking: string; signature: string }
  | { type: "redacted_thinking"; data: string };

export type RustMessage = { role: "user" | "assistant"; content: ContentBlock[] };

export function userContent(
  parts: readonly ThreadUserMessagePart[],
  attachments?: readonly CompleteAttachment[],
): ContentBlock[] {
  const pieces: string[] = [];

  // Attachments first so the model sees the upload context before the
  // composer message ("Uploaded foo.csv. summarise it.").
  for (const att of attachments ?? []) {
    for (const part of att.content ?? []) {
      if (part.type === "text" && part.text) pieces.push(part.text);
    }
  }
  for (const p of parts) {
    if (p.type === "text" && p.text) pieces.push(p.text);
  }

  const text = pieces.join("\n\n");
  return text ? [{ type: "text", text }] : [];
}

export function toolResultFor(part: {
  toolCallId: string;
  result?: unknown;
  isError?: boolean;
}): ContentBlock {
  if (part.result !== undefined) {
    return {
      type: "tool_result",
      tool_use_id: part.toolCallId,
      content:
        typeof part.result === "string"
          ? part.result
          : JSON.stringify(part.result),
      is_error: part.isError || undefined,
    };
  }
  return {
    type: "tool_result",
    tool_use_id: part.toolCallId,
    content: "tool did not finish in a prior run",
    is_error: true,
  };
}

/**
 * One stored assistant message can contain multiple turns of an agent loop
 * (text + tool_use + final text). Anthropic expects each tool_use turn to be
 * its own assistant message followed by a user message of tool_results, so
 * we split the parts back into the canonical alternating sequence.
 *
 * Example: [text₀, tool_use_a, tool_use_b, text₁]  →
 *   assistant: [text₀, tool_use_a, tool_use_b]
 *   user:      [result_a, result_b]
 *   assistant: [text₁]
 */
export function splitAssistantParts(
  parts: readonly ThreadAssistantMessagePart[],
): RustMessage[] {
  const out: RustMessage[] = [];
  let currentAssistant: ContentBlock[] = [];
  let pendingToolResults: ContentBlock[] = [];

  const flush = () => {
    if (currentAssistant.length) {
      out.push({ role: "assistant", content: currentAssistant });
      currentAssistant = [];
    }
    if (pendingToolResults.length) {
      out.push({ role: "user", content: pendingToolResults });
      pendingToolResults = [];
    }
  };

  for (const part of parts) {
    if (part.type === "text") {
      if (pendingToolResults.length) flush();
      if (part.text) currentAssistant.push({ type: "text", text: part.text });
    } else if (part.type === "reasoning") {
      // Stored reasoning parts have no signature — Anthropic would reject
      // them with "Invalid `signature` in `thinking` block". Drop them.
      // (Live in-loop reasoning blocks are round-tripped separately by the
      // chat adapter, which holds signatures in memory.)
      continue;
    } else if (part.type === "tool-call") {
      currentAssistant.push({
        type: "tool_use",
        id: part.toolCallId,
        name: part.toolName,
        input: part.args ?? {},
      });
      pendingToolResults.push(
        toolResultFor({
          toolCallId: part.toolCallId,
          result: part.result,
          isError: part.isError,
        }),
      );
    }
  }

  flush();
  return out;
}

export function toRustMessages(
  messages: readonly ThreadMessage[],
): RustMessage[] {
  const out: RustMessage[] = [];
  for (const m of messages) {
    if (m.role === "user") {
      const content = userContent(m.content, m.attachments);
      if (content.length) out.push({ role: "user", content });
    } else if (m.role === "assistant") {
      out.push(...splitAssistantParts(m.content));
    }
  }
  return out;
}

export function extractSystem(
  messages: readonly ThreadMessage[],
): string | undefined {
  const sys = messages.find((m) => m.role === "system");
  if (!sys) return undefined;
  const text = sys.content
    .map((p) => (p.type === "text" ? p.text : ""))
    .join("");
  return text || undefined;
}

export function parseArgsSafely(argsText: string): unknown {
  if (!argsText) return {};
  try {
    return JSON.parse(argsText);
  } catch {
    return {};
  }
}
