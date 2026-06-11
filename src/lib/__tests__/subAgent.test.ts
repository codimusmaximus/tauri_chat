import { describe, expect, it } from "vitest";

import { renderItemTask } from "../subAgent";

describe("renderItemTask", () => {
  it("substitutes every {{item}} placeholder", () => {
    expect(renderItemTask("Review {{item}}; log {{item}} done", "/a.txt")).toBe(
      "Review /a.txt; log /a.txt done",
    );
  });

  it("appends a labeled item line when no placeholder is present", () => {
    expect(renderItemTask("Review the file.", "/a.txt")).toBe(
      "Review the file.\n\nItem: /a.txt",
    );
  });
});
