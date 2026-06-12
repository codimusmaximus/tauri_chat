// HTML viewer: renders any workspace .html file through the host's hardened
// sandbox (allow-scripts only, null origin, no network). Artifacts the model
// writes with write_file land here as durable files.
//
// A file may declare workspace data dependencies with
//   <meta name="workspace-data" content="/a.csv,/b.json">
// — those files' UTF-8 contents are injected at render time as
// `window.data[path]`, so artifacts stay small and re-render against live
// data without re-embedding it.

import { useEffect, useState } from "react";

import type { ExtensionHost, FileMeta, ViewerPlugin, ViewerProps } from "@/workspace/types";

// Per-file cap on injected data, so a 200MB file referenced by the meta tag
// can't lock the renderer.
const MAX_DATA_FILE_BYTES = 2 * 1024 * 1024;

function dataPathsOf(html: string): string[] {
  const m = html.match(
    /<meta\s+name=["']workspace-data["']\s+content=["']([^"']*)["']/i,
  );
  if (!m) return [];
  return m[1]!
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean);
}

function loadData(
  host: ExtensionHost,
  paths: string[],
): Record<string, string> | undefined {
  const data: Record<string, string> = {};
  for (const p of paths) {
    if (!host.files.exists(p)) continue;
    const bytes = host.files.read(p);
    if (bytes.byteLength > MAX_DATA_FILE_BYTES) continue;
    data[p] = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  }
  return Object.keys(data).length ? data : undefined;
}

function HtmlViewer({ path, host }: ViewerProps) {
  const [tick, setTick] = useState(0);
  useEffect(() => host.files.subscribe(() => setTick((t) => t + 1)), [host]);

  if (!host.files.exists(path)) {
    return (
      <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
        <span>
          <code>{path}</code> is not in the workspace.
        </span>
      </div>
    );
  }
  const html = host.files.readText(path);
  const data = loadData(host, dataPathsOf(html));
  return (
    <div key={tick} className="h-full">
      {host.sandbox.renderHtml(html, { title: path, data })}
    </div>
  );
}

export const htmlViewer: ViewerPlugin = {
  id: "html",
  displayName: "HTML",
  match: (file: FileMeta) => (file.mimeType === "text/html" ? 100 : null),
  component: HtmlViewer,
  modelHint:
    "sandboxed page (allow-scripts only: no network, no host access — bundle any libraries inline). " +
    "Write the file with write_file first; reuse the same path to iterate on one artifact. " +
    "Fragments inherit the app's report stylesheet — write semantic HTML and use its classes instead of restyling: " +
    'h1 + <p class="subtitle"> for the header; h2 for sections; plain <table> (pre-styled; class="num" right-aligns numeric cells); ' +
    '<div class="kpi-grid"> of <div class="kpi"><div class="value">…</div><div class="label">…</div></div> for headline metrics; ' +
    ".card, .grid-2, .badge, .muted, .good/.bad/.warn for layout and emphasis. Dark mode is handled. " +
    'To read workspace files from <script>, declare <meta name="workspace-data" content="/a.csv,/b.json"> — ' +
    "their text contents appear as window.data[path] at render time.",
};

export const htmlExtension = {
  id: "html",
  viewers: [htmlViewer],
};
