import { beforeEach, describe, expect, it } from "vitest";

import { appendManifest, importFile, MANIFEST_PATH } from "../importFiles";
import { _resetForTests, readFile } from "../workspace";

beforeEach(() => _resetForTests());

describe("importFile", () => {
  it("writes the file and computes identity metadata", async () => {
    const data = new TextEncoder().encode("hello import");
    const m = await importFile("/docs/a.txt", data, "/home/u/a.txt");
    expect(m.path).toBe("/docs/a.txt");
    expect(m.size).toBe(data.byteLength);
    expect(m.mimeType).toBe("text/plain");
    expect(m.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(m.source).toBe("/home/u/a.txt");
    expect(readFile("/docs/a.txt")).toBe("hello import");
  });

  it("identical bytes hash identically; different bytes differ", async () => {
    const a = await importFile("/a.bin", new Uint8Array([1, 2, 3]), "src");
    const b = await importFile("/b.bin", new Uint8Array([1, 2, 3]), "src");
    const c = await importFile("/c.bin", new Uint8Array([9, 9, 9]), "src");
    expect(a.sha256).toBe(b.sha256);
    expect(a.sha256).not.toBe(c.sha256);
  });
});

describe("appendManifest", () => {
  it("creates the manifest with a header, then appends without repeating it", async () => {
    const m1 = await importFile("/x.txt", new TextEncoder().encode("x"), "/src/x.txt");
    appendManifest([m1]);
    const first = readFile(MANIFEST_PATH);
    expect(first.startsWith("imported_at,path,size,mime,sha256,source,extra\n")).toBe(true);
    expect(first.trim().split("\n")).toHaveLength(2);

    const m2 = await importFile("/y.txt", new TextEncoder().encode("y"), "/src/y.txt");
    appendManifest([m2]);
    const lines = readFile(MANIFEST_PATH).trim().split("\n");
    expect(lines).toHaveLength(3);
    expect(lines.filter((l) => l.startsWith("imported_at,"))).toHaveLength(1);
    expect(lines[2]).toContain("/y.txt");
  });

  it("escapes commas and quotes in fields", async () => {
    const m = await importFile(
      "/weird, name.txt",
      new TextEncoder().encode("v"),
      '/mnt/usb/she said "hi", twice',
    );
    appendManifest([m]);
    const line = readFile(MANIFEST_PATH).trim().split("\n")[1]!;
    expect(line).toContain('"/weird, name.txt"');
    expect(line).toContain('"/mnt/usb/she said ""hi"", twice"');
  });

  it("does nothing for an empty batch", () => {
    appendManifest([]);
    expect(() => readFile(MANIFEST_PATH)).toThrow();
  });
});
