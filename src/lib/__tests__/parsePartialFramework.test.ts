import { describe, expect, it } from "vitest";
import {
  parsePartialJsonObject,
  getPartialJsonObjectFieldState,
} from "assistant-stream/utils";

describe("assistant-stream parsePartialJsonObject", () => {
  it("decodes a complete string field", () => {
    const args = parsePartialJsonObject('{"code":"hello"}') as unknown as { code: string };
    expect(args.code).toBe("hello");
    expect(getPartialJsonObjectFieldState(args, ["code"])).toBe("complete");
  });

  it("decodes a partial mid-string value as a prefix", () => {
    const args = parsePartialJsonObject('{"code":"hel') as unknown as { code: string };
    expect(args.code).toBe("hel");
    expect(getPartialJsonObjectFieldState(args, ["code"])).toBe("partial");
  });

  it("decodes a partial key (before colon) as no field yet", () => {
    const args = parsePartialJsonObject('{"co') as Record<string, unknown>;
    expect(args.code).toBeUndefined();
  });

  it("treats just-opened-quote (no chars yet) as empty-string field", () => {
    // This is the exact shape of the first delta a model often sends:
    // `{"code":"` arrives, then characters trickle in. If the parser drops
    // the field here, the streaming display stays empty for the first
    // entire string-value delta even though the field has technically
    // started.
    const args = parsePartialJsonObject('{"code":"') as { code?: string };
    expect(typeof args.code).toBe("string");
    expect(args.code).toBe("");
  });

  it("decodes empty input as an empty object with a partial meta", () => {
    const args = parsePartialJsonObject("") as Record<string, unknown>;
    expect(Object.keys(args)).toEqual([]);
  });
});
