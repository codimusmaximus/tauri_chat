import { describe, expect, it } from "vitest";

import { getPartialString, parsePartialObject } from "../partialJson";

describe("parsePartialObject — complete inputs", () => {
  it("parses a flat object with string and number values", () => {
    expect(parsePartialObject('{"a":1,"b":"hi"}')).toEqual([
      { key: "a", value: 1, partial: false },
      { key: "b", value: "hi", partial: false },
    ]);
  });

  it("parses booleans and null", () => {
    expect(parsePartialObject('{"x":true,"y":false,"z":null}')).toEqual([
      { key: "x", value: true, partial: false },
      { key: "y", value: false, partial: false },
      { key: "z", value: null, partial: false },
    ]);
  });

  it("decodes escape sequences in strings", () => {
    expect(parsePartialObject('{"s":"a\\nb\\tc"}')).toEqual([
      { key: "s", value: "a\nb\tc", partial: false },
    ]);
  });

  it("decodes \\uXXXX escapes", () => {
    // "café" — é = U+00E9
    expect(parsePartialObject('{"s":"caf\\u00e9"}')).toEqual([
      { key: "s", value: "café", partial: false },
    ]);
  });

  it("ignores leading/trailing whitespace and spaces around tokens", () => {
    expect(parsePartialObject('  { "a" : 1 , "b" : "x" } ')).toEqual([
      { key: "a", value: 1, partial: false },
      { key: "b", value: "x", partial: false },
    ]);
  });

  it("handles nested objects as opaque values when complete", () => {
    expect(parsePartialObject('{"o":{"x":1,"y":[2,3]}}')).toEqual([
      { key: "o", value: { x: 1, y: [2, 3] }, partial: false },
    ]);
  });

  it("returns empty for non-object input", () => {
    expect(parsePartialObject("[1,2,3]")).toEqual([]);
    expect(parsePartialObject("")).toEqual([]);
    expect(parsePartialObject("garbage")).toEqual([]);
  });
});

describe("parsePartialObject — partial inputs", () => {
  it("returns no fields when only the opening brace has arrived", () => {
    expect(parsePartialObject("{")).toEqual([]);
  });

  it("returns no fields when only a partial key has arrived", () => {
    expect(parsePartialObject('{"pa')).toEqual([]);
  });

  it("returns a partial string field mid-value", () => {
    expect(parsePartialObject('{"path":"/foo.txt","content":"line1\\nlin')).toEqual([
      { key: "path", value: "/foo.txt", partial: false },
      { key: "content", value: "line1\nlin", partial: true },
    ]);
  });

  it("marks an open string with no chars yet as partial", () => {
    expect(parsePartialObject('{"s":"')).toEqual([
      { key: "s", value: "", partial: true },
    ]);
  });

  it("marks an incomplete escape sequence as partial", () => {
    expect(parsePartialObject('{"s":"abc\\')).toEqual([
      { key: "s", value: "abc", partial: true },
    ]);
  });

  it("marks an incomplete \\uXXXX as partial without crashing", () => {
    expect(parsePartialObject('{"s":"abc\\u00')).toEqual([
      { key: "s", value: "abc", partial: true },
    ]);
  });

  it("stops cleanly after a complete pair when the comma is missing", () => {
    // Mid-stream right after one value finishes — we get that field but no
    // assumption about what's next.
    expect(parsePartialObject('{"a":1')).toEqual([
      { key: "a", value: 1, partial: false },
    ]);
  });

  it("marks a nested object as partial when not yet closed", () => {
    const out = parsePartialObject('{"o":{"x":1,"y"');
    expect(out).toHaveLength(1);
    expect(out[0]!.key).toBe("o");
    expect(out[0]!.partial).toBe(true);
    expect(typeof out[0]!.value).toBe("string");
  });
});

describe("getPartialString", () => {
  it("returns the partial value of a named string field", () => {
    expect(getPartialString('{"code":"import pan', "code")).toBe("import pan");
  });

  it("returns the complete value once the closing quote arrives", () => {
    expect(getPartialString('{"code":"import pandas"}', "code")).toBe(
      "import pandas",
    );
  });

  it("returns null when the field hasn't arrived yet", () => {
    expect(getPartialString('{"other":1', "code")).toBeNull();
  });

  it("returns null when the field is not a string", () => {
    expect(getPartialString('{"code":42}', "code")).toBeNull();
  });
});
