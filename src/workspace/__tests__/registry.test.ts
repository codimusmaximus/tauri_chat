// Viewer bidding: the right viewer wins per file type, and the universal
// file viewer keeps every file openable ("open as…" fallback).

import { describe, expect, it } from "vitest";

import type { FileMeta } from "../types";
import { candidateViewers, pickViewer, viewerById } from "../registry";

const file = (path: string, mimeType: string, isText = true): FileMeta => ({
  path,
  size: 100,
  mimeType,
  isText,
});

describe("viewer bidding", () => {
  it("table viewer wins CSV; chat and file viewer remain candidates", () => {
    const csv = file("/sales.csv", "text/csv");
    expect(pickViewer(csv)?.id).toBe("table");
    expect(candidateViewers(csv).map((v) => v.id)).toEqual([
      "table",
      "chat",
      "file",
    ]);
  });

  it("html viewer wins .html", () => {
    expect(pickViewer(file("/report.html", "text/html"))?.id).toBe("html");
  });

  it("markdown viewer wins .md; graph and file viewer are open-as options", () => {
    const md = file("/notes/Jonas Berg.md", "text/markdown");
    expect(pickViewer(md)?.id).toBe("markdown");
    expect(candidateViewers(md).map((v) => v.id)).toEqual([
      "markdown",
      "graph",
      "file",
    ]);
  });

  it("graph viewer wins .graph.json over the json file viewer", () => {
    const g = file("/contacts.graph.json", "application/json");
    expect(pickViewer(g)?.id).toBe("graph");
  });

  it("media viewers take images, video, audio and pdf", () => {
    expect(pickViewer(file("/plot.png", "image/png", false))?.id).toBe("image");
    expect(pickViewer(file("/clip.mp4", "video/mp4", false))?.id).toBe("video");
    expect(pickViewer(file("/rec.mp3", "audio/mpeg", false))?.id).toBe("audio");
    expect(pickViewer(file("/doc.pdf", "application/pdf", false))?.id).toBe("pdf");
  });

  it("excel viewer takes workbooks", () => {
    expect(
      pickViewer(
        file(
          "/sales.xlsx",
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          false,
        ),
      )?.id,
    ).toBe("excel");
  });

  it("json still goes to the file viewer", () => {
    expect(pickViewer(file("/data.json", "application/json"))?.id).toBe("file");
  });

  it("binaries fall back to the file viewer (hex)", () => {
    const bin = file("/unknown.bin", "application/octet-stream", false);
    expect(pickViewer(bin)?.id).toBe("file");
  });

  it("preferred viewer overrides the bid order when capable", () => {
    const csv = file("/sales.csv", "text/csv");
    expect(pickViewer(csv, "file")?.id).toBe("file");
    // Unknown preference falls back to the best bid.
    expect(pickViewer(csv, "nope")?.id).toBe("table");
  });

  it("viewerById resolves registered viewers", () => {
    expect(viewerById("table")?.displayName).toBe("Table");
    expect(viewerById("missing")).toBeUndefined();
  });
});
