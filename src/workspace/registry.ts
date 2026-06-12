// Viewer selection: ask every registered extension to bid on a file.
// Extensions are declared in src/extensions/index.ts (the manifest) — adding
// a viewer to the app is one folder plus one line there.

import { EXTENSIONS } from "@/extensions";
import type { FileMeta, ViewerPlugin } from "./types";

/** Every registered viewer, in manifest order (drives the open_in_panel tool schema). */
export function allViewers(): ViewerPlugin[] {
  return EXTENSIONS.flatMap((e) => e.viewers ?? []);
}

/** Viewers that can open the file, best bid first. */
export function candidateViewers(file: FileMeta): ViewerPlugin[] {
  return allViewers()
    .map((v) => ({ v, score: v.match(file) }))
    .filter((x): x is { v: ViewerPlugin; score: number } => x.score !== null)
    .sort((a, b) => b.score - a.score)
    .map((x) => x.v);
}

export function pickViewer(file: FileMeta, preferredId?: string): ViewerPlugin | undefined {
  const candidates = candidateViewers(file);
  if (preferredId) {
    const hit = candidates.find((v) => v.id === preferredId);
    if (hit) return hit;
  }
  return candidates[0];
}

export function viewerById(id: string): ViewerPlugin | undefined {
  return allViewers().find((v) => v.id === id);
}
