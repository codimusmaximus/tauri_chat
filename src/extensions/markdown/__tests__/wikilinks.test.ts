import { describe, expect, it } from "vitest";

import {
  extractWikilinks,
  linksTo,
  noteName,
  preprocessWikilinks,
  resolveNote,
} from "../wikilinks";

describe("noteName", () => {
  it("strips directories and the .md extension", () => {
    expect(noteName("/notes/Jonas Berg.md")).toBe("Jonas Berg");
    expect(noteName("/deep/dir/x.MD")).toBe("x");
    expect(noteName("plain.md")).toBe("plain");
  });
});

describe("preprocessWikilinks", () => {
  it("rewrites [[Name]] to a wikilink: markdown link", () => {
    expect(preprocessWikilinks("see [[Jonas Berg]] today")).toBe(
      "see [Jonas Berg](wikilink:Jonas%20Berg) today",
    );
  });

  it("supports [[Name|label]]", () => {
    expect(preprocessWikilinks("[[Jonas Berg|the seller]]")).toBe(
      "[the seller](wikilink:Jonas%20Berg)",
    );
  });

  it("leaves fenced code blocks and inline code alone", () => {
    const md = "x [[A]]\n```\n[[B]]\n```\nand `[[C]]` done [[D]]";
    const out = preprocessWikilinks(md);
    expect(out).toContain("[A](wikilink:A)");
    expect(out).toContain("[[B]]");
    expect(out).toContain("`[[C]]`");
    expect(out).toContain("[D](wikilink:D)");
  });

  it("ignores malformed/empty brackets", () => {
    expect(preprocessWikilinks("[[]] and [not a link]")).toBe(
      "[[]] and [not a link]",
    );
  });
});

describe("extractWikilinks", () => {
  it("dedupes case-insensitively, keeps first spelling", () => {
    expect(extractWikilinks("[[A]] [[b]] [[a]] [[B|label]]")).toEqual(["A", "b"]);
  });
});

describe("resolveNote", () => {
  const paths = [
    "/notes/Jonas Berg.md",
    "/scratch/jonas berg.md",
    "/notes/Kari Moen.md",
    "/report.html",
  ];

  it("matches basenames case-insensitively", () => {
    expect(resolveNote("jonas berg", paths)).toBe("/notes/Jonas Berg.md");
  });

  it("prefers /notes/ over other locations", () => {
    expect(resolveNote("Jonas Berg", paths)).toBe("/notes/Jonas Berg.md");
  });

  it("returns undefined for unknown notes and non-md files", () => {
    expect(resolveNote("Nobody", paths)).toBeUndefined();
    expect(resolveNote("report", paths)).toBeUndefined();
  });
});

describe("linksTo", () => {
  it("detects links regardless of case and label", () => {
    expect(linksTo("met [[Jonas Berg|him]] at the dock", "jonas berg")).toBe(true);
    expect(linksTo("met [[Kari Moen]]", "Jonas Berg")).toBe(false);
  });
});
