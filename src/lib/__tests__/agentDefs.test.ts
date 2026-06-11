import { describe, expect, it } from "vitest";

import { _testables } from "../agentDefs";
import { parseFrontmatter, slugify } from "../frontmatter";

const { toDef, merge } = _testables;

describe("parseFrontmatter", () => {
  it("extracts simple key/value pairs and the body", () => {
    const { meta, body } = parseFrontmatter(
      "---\nname: image-describer\ndescription: Describes images\nmodel: litellm/gemma-4-e4b-it\n---\nYou are an analyst.",
    );
    expect(meta.name).toBe("image-describer");
    expect(meta.model).toBe("litellm/gemma-4-e4b-it");
    expect(body).toBe("You are an analyst.");
  });

  it("returns the whole text as body when no frontmatter", () => {
    const { meta, body } = parseFrontmatter("just text");
    expect(meta).toEqual({});
    expect(body).toBe("just text");
  });
});

describe("slugify", () => {
  it("produces tool-safe slugs", () => {
    expect(slugify("Image Describer")).toBe("image_describer");
    expect(slugify("  kripos-litellm! ")).toBe("kripos_litellm");
  });
});

describe("toDef", () => {
  it("builds a definition with tool name from the frontmatter name", () => {
    const def = toDef(
      "---\nname: File Reviewer\ndescription: Reviews files\n---\nBe strict.",
      "fallback",
      "global",
    );
    expect(def?.toolName).toBe("agent_file_reviewer");
    expect(def?.body).toBe("Be strict.");
  });

  it("falls back to the filename and rejects empty bodies", () => {
    expect(toDef("---\ndescription: x\n---\nbody", "my-agent", "project")?.slug).toBe(
      "my_agent",
    );
    expect(toDef("---\nname: x\n---\n   ", "x", "project")).toBeNull();
  });
});

describe("merge", () => {
  it("project definitions override global ones with the same slug", () => {
    const g = toDef("---\nname: a\n---\nglobal body", "a", "global")!;
    const p = toDef("---\nname: a\n---\nproject body", "a", "project")!;
    const merged = merge([g], [p]);
    expect(merged).toHaveLength(1);
    expect(merged[0]!.body).toBe("project body");
  });
});
