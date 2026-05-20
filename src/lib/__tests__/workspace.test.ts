import { beforeEach, describe, expect, it } from "vitest";

import {
  clear,
  deleteFile,
  diffSnapshot,
  exists,
  listFiles,
  normalizePath,
  readFile,
  size,
  snapshot,
  updateFileLines,
  updateFileRegex,
  writeFile,
} from "../workspace";

beforeEach(() => clear());

describe("normalizePath", () => {
  it("resolves bare names to absolute paths", () => {
    expect(normalizePath("hello.txt")).toBe("/hello.txt");
  });

  it("strips redundant slashes and dots", () => {
    expect(normalizePath("/a//b/./c")).toBe("/a/b/c");
  });

  it("resolves parent segments", () => {
    expect(normalizePath("a/b/../c")).toBe("/a/c");
  });

  it("rejects paths that escape root", () => {
    expect(() => normalizePath("../escape")).toThrow(/escapes/);
  });

  it("rejects empty input", () => {
    expect(() => normalizePath("")).toThrow(/required/);
    expect(() => normalizePath("///")).toThrow(/root/);
  });
});

describe("write + read + list", () => {
  it("round-trips text content", () => {
    writeFile("uploads/a.txt", "hello");
    expect(readFile("uploads/a.txt")).toBe("hello");
  });

  it("normalises paths on write", () => {
    writeFile("/uploads/a.txt", "x");
    expect(exists("uploads/a.txt")).toBe(true);
    expect(exists("/uploads/a.txt")).toBe(true);
  });

  it("lists files sorted by path with mime + size", () => {
    writeFile("b.csv", "1,2,3");
    writeFile("a.txt", "hi");
    const ls = listFiles();
    expect(ls.map((f) => f.path)).toEqual(["/a.txt", "/b.csv"]);
    expect(ls[0]!.size).toBe(2);
    expect(ls[1]!.mimeType).toBe("text/csv");
  });

  it("size() reflects file count", () => {
    expect(size()).toBe(0);
    writeFile("a", "x");
    writeFile("b", "y");
    expect(size()).toBe(2);
  });
});

describe("readFile line slicing", () => {
  beforeEach(() => writeFile("doc.txt", "L1\nL2\nL3\nL4\nL5"));

  it("returns full content when no range specified", () => {
    expect(readFile("doc.txt")).toBe("L1\nL2\nL3\nL4\nL5");
  });

  it("returns single line when start === end", () => {
    expect(readFile("doc.txt", { startLine: 3, endLine: 3 })).toBe("L3");
  });

  it("returns inclusive line range", () => {
    expect(readFile("doc.txt", { startLine: 2, endLine: 4 })).toBe("L2\nL3\nL4");
  });

  it("clamps endLine to the last available line", () => {
    expect(readFile("doc.txt", { startLine: 4, endLine: 99 })).toBe("L4\nL5");
  });

  it("clamps startLine to >= 1", () => {
    expect(readFile("doc.txt", { startLine: 0, endLine: 2 })).toBe("L1\nL2");
  });

  it("only startLine implies through end of file", () => {
    expect(readFile("doc.txt", { startLine: 4 })).toBe("L4\nL5");
  });

  it("only endLine implies from start of file", () => {
    expect(readFile("doc.txt", { endLine: 2 })).toBe("L1\nL2");
  });
});

describe("deleteFile", () => {
  it("removes the file", () => {
    writeFile("a", "x");
    deleteFile("a");
    expect(exists("a")).toBe(false);
  });

  it("throws on missing file", () => {
    expect(() => deleteFile("nope")).toThrow(/No such file/);
  });
});

describe("updateFileRegex", () => {
  it("replaces all occurrences by default (g flag)", () => {
    writeFile("a", "one two one three one");
    const res = updateFileRegex("a", "one", "X");
    expect(res.matches).toBe(3);
    expect(readFile("a")).toBe("X two X three X");
  });

  it("returns a unified diff showing the change", () => {
    writeFile("a", "L1\nL2 old\nL3");
    const res = updateFileRegex("a", "old", "new");
    expect(res.diff).toContain("-L2 old");
    expect(res.diff).toContain("+L2 new");
    // 1 line of context above and below
    expect(res.diff).toContain(" L1");
    expect(res.diff).toContain(" L3");
  });

  it("returns '(no changes)' when nothing matches", () => {
    writeFile("a", "hello");
    const res = updateFileRegex("a", "absent", "x");
    expect(res.matches).toBe(0);
    expect(res.diff).toBe("(no changes)");
  });

  it("supports custom flags", () => {
    writeFile("a", "Foo foo FOO");
    updateFileRegex("a", "foo", "X", "gi");
    expect(readFile("a")).toBe("X X X");
  });

  it("expands $1 capture references", () => {
    writeFile("a", "Hello world");
    updateFileRegex("a", "(\\w+) (\\w+)", "$2 $1");
    expect(readFile("a")).toBe("world Hello");
  });

  it("expands $& to the full match", () => {
    writeFile("a", "abc def");
    updateFileRegex("a", "[a-z]+", "<$&>", "g");
    expect(readFile("a")).toBe("<abc> <def>");
  });

  it("escaped $$ becomes a literal $", () => {
    writeFile("a", "x");
    updateFileRegex("a", "x", "$$");
    expect(readFile("a")).toBe("$");
  });

  it("rejects invalid regex", () => {
    writeFile("a", "x");
    expect(() => updateFileRegex("a", "[unclosed", "y")).toThrow(/invalid regex/);
  });
});

describe("updateFileLines", () => {
  beforeEach(() => writeFile("doc.txt", "L1\nL2\nL3\nL4\nL5"));

  it("replaces a single line", () => {
    const r = updateFileLines("doc.txt", 3, 3, "NEW");
    expect(readFile("doc.txt")).toBe("L1\nL2\nNEW\nL4\nL5");
    expect(r).toMatchObject({
      path: "/doc.txt",
      linesBefore: 1,
      linesAfter: 1,
    });
    expect(r.diff).toContain("-L3");
    expect(r.diff).toContain("+NEW");
    // 1 line of context
    expect(r.diff).toContain(" L2");
    expect(r.diff).toContain(" L4");
  });

  it("includes 1 line of context above and below in the diff", () => {
    const r = updateFileLines("doc.txt", 3, 3, "NEW");
    // L1 and L5 are out of context (2+ away), should NOT appear
    expect(r.diff).not.toContain(" L1\n");
    expect(r.diff).not.toContain(" L5");
  });

  it("replaces a multi-line range with single line", () => {
    updateFileLines("doc.txt", 2, 4, "X");
    expect(readFile("doc.txt")).toBe("L1\nX\nL5");
  });

  it("replaces a single line with multiple lines", () => {
    updateFileLines("doc.txt", 1, 1, "A\nB\nC");
    expect(readFile("doc.txt")).toBe("A\nB\nC\nL2\nL3\nL4\nL5");
  });

  it("rejects start > end", () => {
    expect(() => updateFileLines("doc.txt", 4, 2, "x")).toThrow(/invalid line range/);
  });

  it("rejects end past EOF", () => {
    expect(() => updateFileLines("doc.txt", 1, 10, "x")).toThrow(/invalid line range/);
  });

  it("rejects non-integer line numbers", () => {
    expect(() => updateFileLines("doc.txt", 1.5, 2, "x")).toThrow(/integers/);
  });
});

describe("snapshot + diffSnapshot", () => {
  it("detects added, modified, and removed files", () => {
    writeFile("keep.txt", "same");
    writeFile("changes.txt", "before");
    writeFile("goodbye.txt", "bye");
    const before = snapshot();

    writeFile("hello.txt", "hi"); // added
    writeFile("changes.txt", "after"); // modified
    deleteFile("goodbye.txt"); // removed
    const after = snapshot();

    expect(diffSnapshot(before, after)).toEqual({
      added: ["/hello.txt"],
      modified: ["/changes.txt"],
      removed: ["/goodbye.txt"],
    });
  });

  it("detects no changes when content matches", () => {
    writeFile("a", "x");
    const before = snapshot();
    writeFile("a", "x");
    expect(diffSnapshot(before, snapshot())).toEqual({
      added: [],
      modified: [],
      removed: [],
    });
  });

  it("treats different bytes as modified", () => {
    writeFile("a", "x");
    const before = snapshot();
    writeFile("a", "y");
    expect(diffSnapshot(before, snapshot())).toEqual({
      added: [],
      modified: ["/a"],
      removed: [],
    });
  });
});
