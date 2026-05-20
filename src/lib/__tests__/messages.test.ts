import { describe, expect, it } from "vitest";
import type {
  ThreadAssistantMessage,
  ThreadMessage,
  ThreadUserMessage,
  ToolCallMessagePart,
} from "@assistant-ui/react";

import {
  parseArgsSafely,
  splitAssistantParts,
  toRustMessages,
  toolResultFor,
  userContent,
  extractSystem,
} from "../messages";

function userMessage(text: string): ThreadUserMessage {
  return {
    id: "u",
    role: "user",
    content: [{ type: "text", text }],
    attachments: [],
    status: { type: "complete", reason: "stop" },
    createdAt: new Date(),
    metadata: { unstable_state: undefined, custom: {} },
  } as unknown as ThreadUserMessage;
}

function assistantMessage(parts: ThreadAssistantMessage["content"]): ThreadAssistantMessage {
  return {
    id: "a",
    role: "assistant",
    content: parts,
    status: { type: "complete", reason: "stop" },
    createdAt: new Date(),
    metadata: { unstable_state: undefined, custom: {} },
  } as unknown as ThreadAssistantMessage;
}

function toolCall(
  id: string,
  args: unknown,
  result?: unknown,
  isError?: boolean,
): ToolCallMessagePart {
  return {
    type: "tool-call",
    toolCallId: id,
    toolName: "run_python",
    args: args as never,
    argsText: typeof args === "string" ? args : JSON.stringify(args ?? {}),
    result,
    isError,
  };
}

describe("userContent", () => {
  it("joins text parts into a single block", () => {
    expect(userContent([{ type: "text", text: "hello" }])).toEqual([
      { type: "text", text: "hello" },
    ]);
  });

  it("returns empty when no text", () => {
    expect(userContent([])).toEqual([]);
  });

  it("includes attachment text content", () => {
    const out = userContent(
      [],
      [
        {
          id: "a",
          type: "document",
          name: "sales.csv",
          status: { type: "complete" },
          content: [{ type: "text", text: "[Uploaded /sales.csv]" }],
        } as never,
      ],
    );
    expect(out).toEqual([{ type: "text", text: "[Uploaded /sales.csv]" }]);
  });

  it("places attachment notification before composer text", () => {
    const out = userContent(
      [{ type: "text", text: "summarise it" }],
      [
        {
          id: "a",
          type: "document",
          name: "x.csv",
          status: { type: "complete" },
          content: [{ type: "text", text: "[Uploaded /x.csv]" }],
        } as never,
      ],
    );
    expect(out).toEqual([
      { type: "text", text: "[Uploaded /x.csv]\n\nsummarise it" },
    ]);
  });
});

describe("toolResultFor", () => {
  it("stringifies object results", () => {
    expect(
      toolResultFor({ toolCallId: "id", result: { stdout: "hi" } }),
    ).toEqual({
      type: "tool_result",
      tool_use_id: "id",
      content: '{"stdout":"hi"}',
      is_error: undefined,
    });
  });

  it("passes string results through unchanged", () => {
    expect(toolResultFor({ toolCallId: "id", result: "boom", isError: true })).toEqual({
      type: "tool_result",
      tool_use_id: "id",
      content: "boom",
      is_error: true,
    });
  });

  it("synthesizes an error placeholder when result is missing", () => {
    expect(toolResultFor({ toolCallId: "id" })).toEqual({
      type: "tool_result",
      tool_use_id: "id",
      content: "tool did not finish in a prior run",
      is_error: true,
    });
  });
});

describe("splitAssistantParts", () => {
  it("splits text + tool_use + final text into alternating turns", () => {
    const out = splitAssistantParts([
      { type: "text", text: "let me compute that" },
      toolCall("t1", { code: "1+1" }, { stdout: "2\n" }),
      { type: "text", text: "the answer is 2" },
    ]);

    expect(out).toEqual([
      {
        role: "assistant",
        content: [
          { type: "text", text: "let me compute that" },
          { type: "tool_use", id: "t1", name: "run_python", input: { code: "1+1" } },
        ],
      },
      {
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: "t1",
            content: '{"stdout":"2\\n"}',
            is_error: undefined,
          },
        ],
      },
      {
        role: "assistant",
        content: [{ type: "text", text: "the answer is 2" }],
      },
    ]);
  });

  it("groups consecutive parallel tool_uses into one assistant message", () => {
    const out = splitAssistantParts([
      toolCall("a", { code: "1" }, "1"),
      toolCall("b", { code: "2" }, "2"),
      { type: "text", text: "done" },
    ]);

    expect(out).toHaveLength(3);
    expect(out[0]!.role).toBe("assistant");
    expect(out[0]!.content).toHaveLength(2);
    expect(out[1]!.role).toBe("user");
    expect(out[1]!.content).toHaveLength(2);
    expect(out[2]!.content).toEqual([{ type: "text", text: "done" }]);
  });

  it("synthesizes a tool_result for an unfinished prior tool_use", () => {
    const out = splitAssistantParts([
      toolCall("orphan", { code: "x" } /* no result */),
    ]);
    expect(out).toEqual([
      {
        role: "assistant",
        content: [
          { type: "tool_use", id: "orphan", name: "run_python", input: { code: "x" } },
        ],
      },
      {
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: "orphan",
            content: "tool did not finish in a prior run",
            is_error: true,
          },
        ],
      },
    ]);
  });

  it("emits nothing when given an empty parts array", () => {
    expect(splitAssistantParts([])).toEqual([]);
  });

  it("drops reasoning parts from stored history", () => {
    // Reasoning parts loaded from prior sessions have no signature attached
    // (assistant-ui's ReasoningMessagePart shape doesn't carry one). Sending
    // a thinking block back without a signature returns
    // "Invalid `signature` in `thinking` block" — verified live against the API.
    const out = splitAssistantParts([
      { type: "reasoning", text: "Let me think..." },
      { type: "text", text: "The answer is 42." },
    ]);

    expect(out).toEqual([
      {
        role: "assistant",
        content: [{ type: "text", text: "The answer is 42." }],
      },
    ]);
  });

  it("drops reasoning even when it's the only part", () => {
    // Defensive: an assistant message that contains only reasoning should
    // emit nothing rather than an empty assistant turn (Anthropic rejects
    // empty assistant content).
    expect(splitAssistantParts([{ type: "reasoning", text: "hmm" }])).toEqual([]);
  });
});

describe("toRustMessages", () => {
  it("round-trips a full agent loop into alternating roles", () => {
    const messages: ThreadMessage[] = [
      userMessage("compute 1+1 with python"),
      assistantMessage([
        toolCall("t1", { code: "1+1" }, { stdout: "2\n" }),
        { type: "text", text: "the answer is 2" },
      ]),
      userMessage("now compute 2+2"),
    ];

    const out = toRustMessages(messages);

    expect(out.map((m) => m.role)).toEqual([
      "user",
      "assistant",
      "user",
      "assistant",
      "user",
    ]);
    expect(out[1]!.content.some((c) => c.type === "tool_use")).toBe(true);
    expect(out[2]!.content.every((c) => c.type === "tool_result")).toBe(true);
    expect(out[3]!.content).toEqual([
      { type: "text", text: "the answer is 2" },
    ]);
    expect(out[4]!.content).toEqual([{ type: "text", text: "now compute 2+2" }]);
  });
});

describe("extractSystem", () => {
  it("extracts a system prompt from the message list", () => {
    const sys: ThreadMessage = {
      id: "s",
      role: "system",
      content: [{ type: "text", text: "be concise" }],
      status: { type: "complete", reason: "stop" },
      createdAt: new Date(),
      metadata: { unstable_state: undefined, custom: {} },
    } as unknown as ThreadMessage;
    expect(extractSystem([sys, userMessage("hi")])).toBe("be concise");
  });

  it("returns undefined when no system message", () => {
    expect(extractSystem([userMessage("hi")])).toBeUndefined();
  });
});

describe("parseArgsSafely", () => {
  it("parses valid JSON", () => {
    expect(parseArgsSafely('{"code":"print(1)"}')).toEqual({ code: "print(1)" });
  });

  it("returns {} for empty string", () => {
    expect(parseArgsSafely("")).toEqual({});
  });

  it("returns {} for invalid JSON instead of throwing", () => {
    expect(parseArgsSafely('{"code":')).toEqual({});
  });
});
