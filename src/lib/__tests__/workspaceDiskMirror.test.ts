// Verifies that workspace mutations correctly mirror to disk via the
// workspaceDisk module. The disk module is fully mocked — we assert on the
// calls, not on actual filesystem I/O (which requires the Tauri runtime).
//
// Run in isolation: this test imports workspace.ts which is a module-level
// singleton, so we reset its state by importing `clear()` and `setAll(new Map())`
// between cases. The mocked disk module's load returns whatever fixture map
// the test asks for.

import { beforeEach, describe, expect, it, vi } from "vitest";

const persistFile = vi.fn<(path: string, data: Uint8Array) => Promise<void>>(
  async () => {},
);
const unlinkFile = vi.fn<(path: string) => Promise<void>>(async () => {});
const loadAllFromDisk = vi.fn<() => Promise<Map<string, Uint8Array>>>(
  async () => new Map<string, Uint8Array>(),
);

vi.mock("../workspaceDisk", () => ({
  persistFile,
  unlinkFile,
  loadAllFromDisk,
}));

// Imported AFTER the mock so the module picks up the fake.
const ws = await import("../workspace");

beforeEach(() => {
  persistFile.mockClear();
  unlinkFile.mockClear();
  loadAllFromDisk.mockClear();
  // workspace.ts is a module singleton — reset its `initialized` flag and
  // cached init promise so each case starts uninitialized.
  ws._resetForTests();
});

describe("init()", () => {
  it("loads disk contents into memory", async () => {
    loadAllFromDisk.mockResolvedValueOnce(
      new Map([
        ["/a.csv", new TextEncoder().encode("hello")],
        ["/sub/b.txt", new TextEncoder().encode("world")],
      ]),
    );

    await ws.init();

    expect(ws.exists("/a.csv")).toBe(true);
    expect(ws.exists("/sub/b.txt")).toBe(true);
    expect(ws.readFile("/a.csv")).toBe("hello");
  });

  it("does not mirror the initial-load files back to disk", async () => {
    // Regression: if init() accidentally goes through writeFile/setAll's
    // mirror path, every loaded file gets re-written on startup — wasteful
    // and a foot-gun if disk perms change underneath us.
    loadAllFromDisk.mockResolvedValueOnce(
      new Map([["/a.csv", new TextEncoder().encode("hello")]]),
    );

    await ws.init();

    expect(persistFile).not.toHaveBeenCalled();
    expect(unlinkFile).not.toHaveBeenCalled();
  });

  it("is idempotent (second call returns same promise, doesn't reload)", async () => {
    loadAllFromDisk.mockResolvedValueOnce(new Map());

    await ws.init();
    await ws.init();

    expect(loadAllFromDisk).toHaveBeenCalledTimes(1);
  });
});

describe("mutation mirroring (after init)", () => {
  beforeEach(async () => {
    loadAllFromDisk.mockResolvedValueOnce(new Map());
    await ws.init();
    persistFile.mockClear();
    unlinkFile.mockClear();
  });

  it("writeFile mirrors a persistFile call", () => {
    ws.writeFile("/notes.txt", "hi");
    expect(persistFile).toHaveBeenCalledTimes(1);
    expect(persistFile).toHaveBeenCalledWith(
      "/notes.txt",
      expect.any(Uint8Array),
    );
  });

  it("deleteFile mirrors an unlinkFile call", () => {
    ws.writeFile("/notes.txt", "hi");
    persistFile.mockClear();
    ws.deleteFile("/notes.txt");
    expect(unlinkFile).toHaveBeenCalledWith("/notes.txt");
  });

  it("updateFileRegex mirrors a persistFile call for the new contents", () => {
    ws.writeFile("/notes.txt", "foo bar foo");
    persistFile.mockClear();

    ws.updateFileRegex("/notes.txt", "foo", "baz");

    expect(persistFile).toHaveBeenCalledTimes(1);
    const [path, bytes] = persistFile.mock.calls[0]!;
    expect(path).toBe("/notes.txt");
    expect(new TextDecoder().decode(bytes as Uint8Array)).toBe("baz bar baz");
  });

  it("updateFileLines mirrors a persistFile call", () => {
    ws.writeFile("/notes.txt", "a\nb\nc");
    persistFile.mockClear();

    ws.updateFileLines("/notes.txt", 2, 2, "B");

    expect(persistFile).toHaveBeenCalledTimes(1);
    const [, bytes] = persistFile.mock.calls[0]!;
    expect(new TextDecoder().decode(bytes as Uint8Array)).toBe("a\nB\nc");
  });

  it("setAll mirrors only the diff, not every file", () => {
    // Seed two files in memory and on "disk".
    ws.writeFile("/a.csv", "A");
    ws.writeFile("/b.csv", "B");
    persistFile.mockClear();
    unlinkFile.mockClear();

    // Pyodide round-trip: same A, modified B, new C, removed nothing extra.
    ws.setAll(
      new Map([
        ["/a.csv", new TextEncoder().encode("A")],
        ["/b.csv", new TextEncoder().encode("B-modified")],
        ["/c.csv", new TextEncoder().encode("C")],
      ]),
    );

    // a.csv unchanged → no mirror call.
    // b.csv modified → one mirror call.
    // c.csv added → one mirror call.
    const persistedPaths = persistFile.mock.calls.map((c) => c[0]);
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
    expect(unlinkFile).toHaveBeenCalledWith("/b.csv");
    expect(persistFile).not.toHaveBeenCalled();
  });
});

describe("mutations before init() are not mirrored", () => {
  it("writeFile is a no-op on disk before init runs", () => {
    // Note: in real usage init() runs first via App.tsx. This test guards
    // against accidental writes during tests / before startup completes.
    ws.writeFile("/notes.txt", "hi");
    expect(persistFile).not.toHaveBeenCalled();
  });
});
