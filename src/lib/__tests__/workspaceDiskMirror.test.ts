// Verifies that workspace mutations correctly mirror to disk via the
// workspaceDisk module — and that thread switching loads the right tree.
// The disk module is fully mocked; we assert on the calls, not real I/O.

import { beforeEach, describe, expect, it, vi } from "vitest";

const persistFile = vi.fn<
  (threadId: string, path: string, data: Uint8Array) => Promise<void>
>(async () => {});
const unlinkFile = vi.fn<(threadId: string, path: string) => Promise<void>>(
  async () => {},
);
const loadAllFromDisk = vi.fn<
  (threadId: string) => Promise<Map<string, Uint8Array>>
>(async () => new Map<string, Uint8Array>());
const deleteThreadWorkspace = vi.fn<(threadId: string) => Promise<void>>(
  async () => {},
);

vi.mock("../workspaceDisk", () => ({
  persistFile,
  unlinkFile,
  loadAllFromDisk,
  deleteThreadWorkspace,
}));

// Imported AFTER the mock so the module picks up the fake.
const ws = await import("../workspace");

beforeEach(() => {
  persistFile.mockClear();
  unlinkFile.mockClear();
  loadAllFromDisk.mockClear();
  deleteThreadWorkspace.mockClear();
  // workspace.ts is a module singleton — reset to "no active thread" so
  // each case starts clean.
  ws._resetForTests();
});

describe("switchThread()", () => {
  it("loads the thread's disk contents into memory", async () => {
    loadAllFromDisk.mockResolvedValueOnce(
      new Map([
        ["/a.csv", new TextEncoder().encode("hello")],
        ["/sub/b.txt", new TextEncoder().encode("world")],
      ]),
    );

    await ws.switchThread("t-1");

    expect(loadAllFromDisk).toHaveBeenCalledWith("t-1");
    expect(ws.exists("/a.csv")).toBe(true);
    expect(ws.exists("/sub/b.txt")).toBe(true);
    expect(ws.readFile("/a.csv")).toBe("hello");
  });

  it("does not mirror the loaded files back to disk", async () => {
    // Regression: if switchThread accidentally goes through writeFile's
    // mirror path, every loaded file gets re-written on every chat switch.
    loadAllFromDisk.mockResolvedValueOnce(
      new Map([["/a.csv", new TextEncoder().encode("hello")]]),
    );

    await ws.switchThread("t-1");

    expect(persistFile).not.toHaveBeenCalled();
    expect(unlinkFile).not.toHaveBeenCalled();
  });

  it("clears prior thread's files when switching", async () => {
    loadAllFromDisk.mockResolvedValueOnce(
      new Map([["/from-t1.txt", new TextEncoder().encode("t1")]]),
    );
    await ws.switchThread("t-1");
    expect(ws.exists("/from-t1.txt")).toBe(true);

    loadAllFromDisk.mockResolvedValueOnce(
      new Map([["/from-t2.txt", new TextEncoder().encode("t2")]]),
    );
    await ws.switchThread("t-2");

    expect(ws.exists("/from-t1.txt")).toBe(false);
    expect(ws.exists("/from-t2.txt")).toBe(true);
  });

  it("switching to null clears the workspace", async () => {
    loadAllFromDisk.mockResolvedValueOnce(
      new Map([["/a.csv", new TextEncoder().encode("hi")]]),
    );
    await ws.switchThread("t-1");
    expect(ws.size()).toBe(1);

    await ws.switchThread(null);
    expect(ws.size()).toBe(0);
    // No disk load attempted for null.
    expect(loadAllFromDisk).toHaveBeenCalledTimes(1);
  });
});

describe("mutation mirroring (after switchThread)", () => {
  beforeEach(async () => {
    loadAllFromDisk.mockResolvedValueOnce(new Map());
    await ws.switchThread("t-1");
    persistFile.mockClear();
    unlinkFile.mockClear();
  });

  it("writeFile mirrors a persistFile call scoped to the current thread", () => {
    ws.writeFile("/notes.txt", "hi");
    expect(persistFile).toHaveBeenCalledTimes(1);
    expect(persistFile).toHaveBeenCalledWith(
      "t-1",
      "/notes.txt",
      expect.any(Uint8Array),
    );
  });

  it("deleteFile mirrors an unlinkFile call scoped to the current thread", () => {
    ws.writeFile("/notes.txt", "hi");
    persistFile.mockClear();
    ws.deleteFile("/notes.txt");
    expect(unlinkFile).toHaveBeenCalledWith("t-1", "/notes.txt");
  });

  it("updateFileRegex mirrors a persistFile call for the new contents", () => {
    ws.writeFile("/notes.txt", "foo bar foo");
    persistFile.mockClear();

    ws.updateFileRegex("/notes.txt", "foo", "baz");

    expect(persistFile).toHaveBeenCalledTimes(1);
    const [tid, path, bytes] = persistFile.mock.calls[0]!;
    expect(tid).toBe("t-1");
    expect(path).toBe("/notes.txt");
    expect(new TextDecoder().decode(bytes as Uint8Array)).toBe("baz bar baz");
  });

  it("updateFileLines mirrors a persistFile call", () => {
    ws.writeFile("/notes.txt", "a\nb\nc");
    persistFile.mockClear();

    ws.updateFileLines("/notes.txt", 2, 2, "B");

    expect(persistFile).toHaveBeenCalledTimes(1);
    const [, , bytes] = persistFile.mock.calls[0]!;
    expect(new TextDecoder().decode(bytes as Uint8Array)).toBe("a\nB\nc");
  });

  it("setAll mirrors only the diff, not every file", () => {
    ws.writeFile("/a.csv", "A");
    ws.writeFile("/b.csv", "B");
    persistFile.mockClear();
    unlinkFile.mockClear();

    // Pyodide round-trip: same A, modified B, new C.
    ws.setAll(
      new Map([
        ["/a.csv", new TextEncoder().encode("A")],
        ["/b.csv", new TextEncoder().encode("B-modified")],
        ["/c.csv", new TextEncoder().encode("C")],
      ]),
    );

    const persistedPaths = persistFile.mock.calls.map((c) => c[1]);
    expect(persistedPaths.sort()).toEqual(["/b.csv", "/c.csv"]);
    expect(unlinkFile).not.toHaveBeenCalled();
  });

  it("setAll mirrors removals when files disappear from the new map", () => {
    ws.writeFile("/a.csv", "A");
    ws.writeFile("/b.csv", "B");
    persistFile.mockClear();
    unlinkFile.mockClear();

    ws.setAll(new Map([["/a.csv", new TextEncoder().encode("A")]]));

    expect(unlinkFile).toHaveBeenCalledTimes(1);
    expect(unlinkFile).toHaveBeenCalledWith("t-1", "/b.csv");
    expect(persistFile).not.toHaveBeenCalled();
  });
});

describe("mutations before any switchThread() are not mirrored", () => {
  it("writeFile is a no-op on disk before a thread is selected", () => {
    ws.writeFile("/notes.txt", "hi");
    expect(persistFile).not.toHaveBeenCalled();
    // But still goes into memory so the UI is responsive.
    expect(ws.exists("/notes.txt")).toBe(true);
  });
});

describe("purgeThread", () => {
  it("delegates to deleteThreadWorkspace on disk", async () => {
    await ws.purgeThread("t-gone");
    expect(deleteThreadWorkspace).toHaveBeenCalledWith("t-gone");
  });
});
