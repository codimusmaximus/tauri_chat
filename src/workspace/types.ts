// The workspace-panel extension contract (docs/WORKSPACE_PANEL.md).
//
// Extensions (src/extensions/*) may import ONLY this module from the
// workspace host; everything else (file access, panel control) reaches them
// through the `host` prop. The host side (panel.tsx, registry.ts, host.ts)
// is the only code that imports lib/workspace.ts directly.

import type { ComponentType, ReactNode } from "react";

/** Mirrors lib/workspace.ts FileEntry without importing it. */
export type FileMeta = {
  path: string;
  size: number;
  mimeType: string;
  isText: boolean;
};

/** Who initiated a panel navigation — drives the focus rules. */
export type OpenSource = "llm" | "user";

/** One history entry: what's displayed and how. */
export type PanelEntry = {
  path: string;
  /** Viewer id; undefined = highest bidder at render time. */
  viewerId?: string;
  /** Viewer-specific options, e.g. {sheet: "Q3"} or {table: "messages"}.
   * Each viewer versions its own schema. */
  options?: Record<string, unknown>;
};

export type ViewerProps = {
  path: string;
  options: Record<string, unknown>;
  host: ExtensionHost;
};

export type ViewerPlugin = {
  id: string;
  /** Shown in the panel's "open as…" switcher. */
  displayName: string;
  /**
   * Bid on a file: higher score wins, null = cannot open it. Convention:
   * 100 exact format match (csv → table), 50 family match (image/*),
   * 1 universal fallback (file viewer opens anything).
   */
  match: (file: FileMeta) => number | null;
  component: ComponentType<ViewerProps>;
  /**
   * Model-facing usage note, assembled into the `open_in_panel` tool
   * description: when to pick this viewer and what `options` it accepts.
   * Omit when automatic selection by file type is all the model needs.
   */
  modelHint?: string;
  /**
   * Small content echo returned to the model when it opens a file with this
   * viewer (e.g. CSV header + first rows). The user sees the full file in
   * the panel; this is context, not presentation. Throwing means no sample.
   */
  sample?: (
    path: string,
    host: ExtensionHost,
    options?: Record<string, unknown>,
  ) => unknown;
};

export type WorkspaceExtension = {
  id: string;
  viewers?: ViewerPlugin[];
};

export type SandboxOptions = {
  title?: string;
  /** CSS height; defaults to 100%. */
  height?: string | number;
  /** Workspace file contents exposed to the page as `window.data[path]`. */
  data?: Record<string, string>;
};

/** The only API surface extensions get. */
export type ExtensionHost = {
  files: {
    /** Bytes of a workspace file. Throws if missing. */
    read(path: string): Uint8Array;
    /** UTF-8 text of a workspace file. Throws if missing. */
    readText(path: string): string;
    exists(path: string): boolean;
    list(): FileMeta[];
    /** Fires on any workspace mutation (run_python writes, deletes, …). */
    subscribe(cb: () => void): () => void;
  };
  panel: {
    open(path: string, opts?: { viewerId?: string; options?: Record<string, unknown> }): void;
  };
  /** Render model-authored HTML in the hardened sandbox (allow-scripts only,
   * no same-origin, no network). The single audited implementation. */
  sandbox: {
    renderHtml(html: string, opts?: SandboxOptions): ReactNode;
  };
};
