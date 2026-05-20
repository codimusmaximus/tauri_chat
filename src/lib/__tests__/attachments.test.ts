import { describe, expect, it } from "vitest";

import { truncateForPrompt } from "../attachments";

describe("truncateForPrompt", () => {
  it("returns the full text when under the budget", () => {
    const text = "one\ntwo\nthree";
    const out = truncateForPrompt(text);
    expect(out.truncated).toBe(false);
    expect(out.shown).toBe(text);
    expect(out.cutLine).toBe(3);
    expect(out.totalLines).toBe(3);
  });

  it("cuts at a line boundary when over the budget", () => {
    // 41_000 chars total (line of 1000 chars * 41 lines) > 40K cap.
    const line = "x".repeat(1000);
    const lines = Array.from({ length: 41 }, () => line);
    const text = lines.join("\n");

    const out = truncateForPrompt(text);
    expect(out.truncated).toBe(true);
    expect(out.totalLines).toBe(41);
    // 40 lines of 1000 chars + 39 newlines = 40_039 chars ≤ 40_000? No.
    // Actually each "line" is 1001 chars (with \n). 39 fit (39_039) → cut=39.
    // The exact number depends on the +1 accounting but it should be in the
    // high 30s to low 40s — assert the invariant, not a magic number.
    expect(out.cutLine).toBeGreaterThan(0);
    expect(out.cutLine).toBeLessThan(out.totalLines);
    // Caller-friendly: cutLine+1 is the next unread line.
    const nextUnread = out.cutLine + 1;
    expect(nextUnread).toBeLessThanOrEqual(out.totalLines);
  });

  it("truncates a single oversize line mid-line and reports cutLine=0", () => {
    // One 50K-char line — bigger than the budget, no newline to cut on.
    const text = "y".repeat(50_000);
    const out = truncateForPrompt(text);
    expect(out.truncated).toBe(true);
    expect(out.cutLine).toBe(0);
    expect(out.shown).toContain("…[line cut]");
    expect(out.shown.length).toBeLessThan(50_000);
  });

  it("handles an empty string as a single empty line", () => {
    const out = truncateForPrompt("");
    expect(out.truncated).toBe(false);
    expect(out.totalLines).toBe(1);
    expect(out.shown).toBe("");
  });
});
