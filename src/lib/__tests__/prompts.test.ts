import { describe, expect, it } from "vitest";

import { DEFAULT_PROMPTS, resolvePrompt } from "../prompts";
import type { ConfigInfo } from "../models";

const cfg = {
  prompts: { workspace: "override-workspace" },
} as unknown as ConfigInfo;

describe("resolvePrompt", () => {
  it("returns the built-in default when there is no config override", () => {
    expect(resolvePrompt("workspace", null)).toBe(DEFAULT_PROMPTS.workspace);
    expect(resolvePrompt("python_namespace", null)).toBe(
      DEFAULT_PROMPTS.python_namespace,
    );
    expect(resolvePrompt("sub_agent_contract", null)).toBe(
      DEFAULT_PROMPTS.sub_agent_contract,
    );
  });

  it("returns the config override when present", () => {
    expect(resolvePrompt("workspace", cfg)).toBe("override-workspace");
  });

  it("ignores blank config overrides and falls back to the default", () => {
    const blank = {
      prompts: { workspace: "   " },
    } as unknown as ConfigInfo;
    expect(resolvePrompt("workspace", blank)).toBe(DEFAULT_PROMPTS.workspace);
  });

  it("falls back to the default for a name missing from the config", () => {
    expect(resolvePrompt("figure_refs", cfg)).toBe(DEFAULT_PROMPTS.figure_refs);
  });
});
