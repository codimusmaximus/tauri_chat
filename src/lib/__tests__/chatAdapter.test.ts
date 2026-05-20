import { describe, expect, it, vi, beforeEach } from "vitest";

// Mock @tauri-apps/api/core BEFORE importing chatAdapter.
let lastChannel: { onmessage: ((e: unknown) => void) | null } | null = null;
let invokeCalls: { cmd: string; args: unknown }[] = [];

vi.mock("@tauri-apps/api/core", () => {
  class Channel<T> {
    onmessage: ((e: T) => void) | null = null;
  }
  return {
    Channel,
    invoke: vi.fn((cmd: string, args: unknown) => {
      invokeCalls.push({ cmd, args });
      // Capture the channel passed to chat_stream.
      if (cmd === "chat_stream" && args && typeof args === "object") {
        const a = args as { onEvent?: typeof lastChannel };
        if (a.onEvent) lastChannel = a.onEvent;
      }
      if (cmd === "chat_stream") return Promise.resolve();
      return Promise.resolve();
    }),
  };
});

vi.mock("../settings", () => ({
  loadSettings: vi.fn(async () => ({
    apiKey: "test-key",
    model: "claude-opus-4-7",
    systemPrompt: "",
    thinkingBudget: null,
  })),
}));

vi.mock("../thinking", () => ({
  getThreadThinkingBudget: vi.fn(() => null),
  getCurrentThreadId: vi.fn(() => null),
}));

vi.mock("../messages", async () => {
  const real = await vi.importActual<typeof import("../messages")>("../messages");
  return real;
});

import { tauriChatAdapter } from "../chatAdapter";

function send(event: unknown) {
  if (!lastChannel?.onmessage) throw new Error("channel not ready");
  lastChannel.onmessage(event);
}

beforeEach(() => {
  lastChannel = null;
  invokeCalls = [];
});

describe("tauriChatAdapter — tool args streaming", () => {
  it("yields ToolCallMessagePart with progressively growing argsText", async () => {
    const ac = new AbortController();
    const gen = tauriChatAdapter.run({
      messages: [],
      runConfig: {},
      abortSignal: ac.signal,
      context: {
        tools: {},
        system: undefined,
      } as never,
      unstable_getMessage: () => ({}) as never,
    });

    // Drain yields concurrently while we push events.
    const yields: { content: readonly unknown[] }[] = [];
    const drain = (async () => {
      for await (const r of gen as AsyncGenerator<{
        content?: readonly unknown[];
      }>) {
        if (r.content) yields.push({ content: r.content });
      }
    })();

    // Wait for chat_stream invoke to capture the channel.
    await vi.waitFor(() => {
      if (!lastChannel?.onmessage) throw new Error("waiting");
    });

    send({ kind: "toolUseStart", id: "tu_1", name: "run_python" });
    send({ kind: "toolUseInputDelta", id: "tu_1", partialJson: '{"code":"' });
    send({
      kind: "toolUseInputDelta",
      id: "tu_1",
      partialJson: 'import pandas',
    });
    send({ kind: "toolUseInputDelta", id: "tu_1", partialJson: '"}' });
    send({ kind: "toolUseStop", id: "tu_1" });
    send({ kind: "done", stopReason: "end_turn" });

    // Give the generator a tick to drain.
    await new Promise((r) => setTimeout(r, 50));
    ac.abort();
    await drain.catch(() => {});

    // Pluck out the snapshots of argsText for the tool part across yields.
    const argsTexts = yields
      .map((y) => {
        const tool = (y.content as Array<{ type: string; argsText?: string }>)
          .find((p) => p.type === "tool-call");
        return tool?.argsText;
      })
      .filter((t): t is string => t !== undefined);

    // Drop duplicate consecutive snapshots (no-op yields after the model
    // stopped streaming the tool but before we sent `done`).
    const unique: string[] = [];
    for (const t of argsTexts) {
      if (unique[unique.length - 1] !== t) unique.push(t);
    }

    expect(unique).toEqual([
      "",
      '{"code":"',
      '{"code":"import pandas',
      '{"code":"import pandas"}',
    ]);

    // Each tool-call snapshot must also carry a progressively-decoded `args`
    // — the framework's `useToolArgsStatus` reads from `args`, not argsText.
    const argsByText = new Map<string, unknown>();
    for (const y of yields) {
      const tool = (y.content as Array<{
        type: string;
        argsText?: string;
        args?: unknown;
      }>).find((p) => p.type === "tool-call");
      if (tool?.argsText !== undefined && tool.args !== undefined) {
        argsByText.set(tool.argsText, tool.args);
      }
    }
    expect((argsByText.get('{"code":"') as { code?: string }).code).toBe("");
    expect((argsByText.get('{"code":"import pandas') as { code?: string }).code).toBe(
      "import pandas",
    );
    expect((argsByText.get('{"code":"import pandas"}') as { code?: string }).code).toBe(
      "import pandas",
    );

    // Each *distinct* snapshot must be a NEW object so React/store sees an
    // update. We compare references at the indices where argsText changed.
    const toolParts = yields.map(
      (y) =>
        (y.content as Array<{ type: string; argsText?: string }>).find(
          (p) => p.type === "tool-call",
        ),
    );
    const indicesByText = new Map<string, number>();
    for (let i = 0; i < toolParts.length; i++) {
      const t = toolParts[i]?.argsText ?? "";
      if (!indicesByText.has(t)) indicesByText.set(t, i);
    }
    const refs = Array.from(indicesByText.values()).map((i) => toolParts[i]);
    for (let i = 1; i < refs.length; i++) {
      expect(refs[i]).not.toBe(refs[i - 1]);
    }
  });
});
