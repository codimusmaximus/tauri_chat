// The ExtensionHost implementation — the only bridge between extensions and
// the app. Wraps lib/workspace.ts for file access and state.ts for panel
// control; extensions never import either directly.

import * as ws from "@/lib/workspace";
import { openInPanel } from "./state";
import { renderSandboxedHtml } from "./sandbox";
import type { ExtensionHost } from "./types";

export const host: ExtensionHost = {
  files: {
    read(path) {
      const bytes = ws.getBytes(path);
      if (!bytes) throw new Error(`No such file: ${path}`);
      return bytes;
    },
    readText(path) {
      return ws.readFile(path);
    },
    exists(path) {
      return ws.exists(path);
    },
    list() {
      return ws.listFiles();
    },
    subscribe(cb) {
      return ws.subscribe(cb);
    },
  },
  panel: {
    // Anything an extension itself triggers (a link inside a viewer, a
    // drill-down) is a user gesture — extensions render UI, users click it.
    open(path, opts) {
      openInPanel(
        { path: ws.normalizePath(path), viewerId: opts?.viewerId, options: opts?.options },
        "user",
      );
    },
  },
  sandbox: {
    renderHtml: renderSandboxedHtml,
  },
};

/**
 * Open a file in the panel on behalf of the model (tools). Validates the
 * path; returns whether the entry took the screen (focus rules may drop it).
 */
export function llmOpenInPanel(
  path: string,
  opts?: { viewerId?: string; options?: Record<string, unknown> },
): boolean {
  const norm = ws.normalizePath(path);
  if (!ws.exists(norm)) throw new Error(`No such file: ${norm}`);
  return openInPanel({ path: norm, viewerId: opts?.viewerId, options: opts?.options }, "llm");
}

/** User-gesture open with path validation (cards, links, file list). */
export function userOpenInPanel(
  path: string,
  opts?: { viewerId?: string; options?: Record<string, unknown> },
): boolean {
  const norm = ws.normalizePath(path);
  if (!ws.exists(norm)) return false;
  return openInPanel({ path: norm, viewerId: opts?.viewerId, options: opts?.options }, "user");
}
