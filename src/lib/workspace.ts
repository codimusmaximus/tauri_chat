// In-browser workspace store: a flat namespace of files identified by
// absolute paths under "/". Scoped per PROJECT — every chat in a project
// shares one folder (see lib/projects.ts). Backed by
// `$APPDATA/workspace/<projectId>/` on disk via `workspaceDisk.ts`.
//
// Lifecycle: call `switchThread(scopeId)` with the current project id
// whenever it changes (CurrentThreadBinder does this; the function name
// predates projects). Mutations mirror to disk best-effort (async,
// fire-and-forget; failures are logged but don't block the UI) using the
// currently active scope id.

import { createPatch } from "diff";

import {
  deleteThreadWorkspace,
  loadAllFromDisk,
  persistFile,
  unlinkFile,
} from "./workspaceDisk";

export type FileEntry = {
  path: string;
  size: number;
  mimeType: string;
  isText: boolean;
};

export type WorkspaceDiff = {
  added: string[];
  modified: string[];
  removed: string[];
};

const files = new Map<string, Uint8Array>();
const subscribers = new Set<() => void>();
let currentThreadId: string | null = null;
// Bumped on every switchThread call so a late-arriving disk load can detect
// that the user has already moved on and skip its commit.
let switchEpoch = 0;

function notify() {
  for (const cb of subscribers) cb();
}

// Last disk-mirror failure, surfaced in the UI (WorkspaceFilesButton). A
// silently failing mirror means "persistence" quietly becomes session-only —
// that must be visible, not just a console line.
let diskError: string | null = null;

export function getDiskError(): string | null {
  return diskError;
}

function setDiskError(err: unknown | null): void {
  const next = err === null ? null : err instanceof Error ? err.message : String(err);
  if (next === diskError) return;
  diskError = next;
  notify();
}

function mirrorWrite(path: string, data: Uint8Array): void {
  const tid = currentThreadId;
  if (!tid) return;
  persistFile(tid, path, data)
    .then(() => setDiskError(null))
    .catch((err) => {
      console.error("[workspace] disk write failed", tid, path, err);
      setDiskError(err);
    });
}

function mirrorDelete(path: string): void {
  const tid = currentThreadId;
  if (!tid) return;
  unlinkFile(tid, path).catch((err) =>
    console.error("[workspace] disk delete failed", tid, path, err),
  );
}

/**
 * Switch the active thread. Synchronously clears the in-memory map and
 * notifies subscribers (so UI immediately reflects the new empty/loading
 * state), then asynchronously loads the new thread's files from disk and
 * commits them — unless another switch has fired in the meantime.
 *
 * Passing `null` (e.g. when no thread is selected) clears the workspace and
 * makes subsequent mutations no-ops on disk. They still update the in-memory
 * map so the UI stays responsive.
 */
export async function switchThread(threadId: string | null): Promise<void> {
  if (threadId === currentThreadId) return;
  const epoch = ++switchEpoch;
  currentThreadId = threadId;
  files.clear();
  notify();
  if (!threadId) return;
  const disk = await loadAllFromDisk(threadId);
  if (epoch !== switchEpoch) return; // another switch happened — discard
  // Merge: don't clobber writes that happened during the await (rare, but
  // possible if the user uploaded a file before load completed).
  for (const [k, v] of disk) {
    if (!files.has(k)) files.set(k, v);
  }
  notify();
}

/** Remove all on-disk traces of a thread's workspace. Called by the thread
 * delete flow so we don't leak storage when a chat is removed. */
export async function purgeThread(threadId: string): Promise<void> {
  await deleteThreadWorkspace(threadId);
}

export function subscribe(cb: () => void): () => void {
  subscribers.add(cb);
  return () => {
    subscribers.delete(cb);
  };
}

export function normalizePath(input: string): string {
  if (typeof input !== "string" || !input.trim()) {
    throw new Error("path is required");
  }
  // Strip leading slashes, then resolve . and .. segments.
  const parts = input
    .replace(/^\/+/, "")
    .split("/")
    .filter((p) => p && p !== ".");
  const resolved: string[] = [];
  for (const part of parts) {
    if (part === "..") {
      if (resolved.length === 0) {
        throw new Error(`path "${input}" escapes workspace root`);
      }
      resolved.pop();
    } else {
      resolved.push(part);
    }
  }
  if (resolved.length === 0) {
    throw new Error("path resolves to workspace root, expected a file");
  }
  return "/" + resolved.join("/");
}

const TEXT_EXT_BY_MIME: Record<string, string> = {
  ".txt": "text/plain",
  ".md": "text/markdown",
  ".markdown": "text/markdown",
  ".json": "application/json",
  ".jsonl": "application/jsonl",
  ".csv": "text/csv",
  ".tsv": "text/tab-separated-values",
  ".html": "text/html",
  ".xml": "application/xml",
  ".yaml": "application/yaml",
  ".yml": "application/yaml",
  ".toml": "application/toml",
  ".ini": "text/plain",
  ".log": "text/plain",
  ".py": "text/x-python",
  ".js": "text/javascript",
  ".ts": "text/typescript",
  ".tsx": "text/typescript",
  ".rs": "text/x-rust",
  ".go": "text/x-go",
  ".sh": "text/x-shellscript",
  ".sql": "application/sql",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".pdf": "application/pdf",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".xls": "application/vnd.ms-excel",
  ".db": "application/vnd.sqlite3",
  ".sqlite": "application/vnd.sqlite3",
  ".bmp": "image/bmp",
  ".tif": "image/tiff",
  ".tiff": "image/tiff",
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".webm": "video/webm",
  ".mkv": "video/x-matroska",
  ".avi": "video/x-msvideo",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".m4a": "audio/mp4",
  ".ogg": "audio/ogg",
  ".opus": "audio/opus",
  ".flac": "audio/flac",
};

export function inferMime(path: string): string {
  const lower = path.toLowerCase();
  const dot = lower.lastIndexOf(".");
  if (dot === -1) return "application/octet-stream";
  return TEXT_EXT_BY_MIME[lower.slice(dot)] ?? "application/octet-stream";
}

function isLikelyText(data: Uint8Array): boolean {
  // Heuristic: no NULs in first 8KB, mostly printable.
  const sample = data.slice(0, 8192);
  for (let i = 0; i < sample.length; i++) {
    const b = sample[i]!;
    if (b === 0) return false;
  }
  return true;
}

export function writeFile(
  path: string,
  content: string | Uint8Array,
): { path: string; size: number } {
  const norm = normalizePath(path);
  const data =
    typeof content === "string" ? new TextEncoder().encode(content) : content;
  files.set(norm, data);
  mirrorWrite(norm, data);
  notify();
  return { path: norm, size: data.byteLength };
}

export type ReadOptions = {
  startLine?: number;
  endLine?: number;
};

export function readFile(path: string, opts: ReadOptions = {}): string {
  const norm = normalizePath(path);
  const data = files.get(norm);
  if (!data) throw new Error(`No such file: ${norm}`);
  const text = new TextDecoder("utf-8", { fatal: false }).decode(data);
  if (opts.startLine === undefined && opts.endLine === undefined) return text;

  const lines = text.split("\n");
  const start = Math.max(1, opts.startLine ?? 1);
  const end = Math.min(lines.length, opts.endLine ?? lines.length);
  if (start > end) return "";
  return lines.slice(start - 1, end).join("\n");
}

export function deleteFile(path: string): { path: string } {
  const norm = normalizePath(path);
  if (!files.delete(norm)) throw new Error(`No such file: ${norm}`);
  mirrorDelete(norm);
  notify();
  return { path: norm };
}

export function exists(path: string): boolean {
  try {
    return files.has(normalizePath(path));
  } catch {
    return false;
  }
}

export function listFiles(): FileEntry[] {
  return [...files.entries()]
    .map(([path, data]) => ({
      path,
      size: data.byteLength,
      mimeType: inferMime(path),
      isText: isLikelyText(data),
    }))
    .sort((a, b) => a.path.localeCompare(b.path));
}

/**
 * Build a unified diff between two strings, showing 1 line of context above
 * and below each hunk. Returns "(no changes)" when contents are identical.
 */
function unifiedDiff(path: string, before: string, after: string): string {
  if (before === after) return "(no changes)";
  // createPatch emits a standard unified diff with file headers we can trim.
  const patch = createPatch(path, before, after, "", "", { context: 1 });
  // Drop the "Index:" / "===" / "---" / "+++" header lines so the model sees
  // just the hunks, which is what's useful here.
  return patch
    .split("\n")
    .filter(
      (line) =>
        !line.startsWith("Index:") &&
        !line.startsWith("===") &&
        !line.startsWith("--- ") &&
        !line.startsWith("+++ ") &&
        !(line.startsWith("\\ No newline") && false),
    )
    .join("\n")
    .trim();
}

export function updateFileRegex(
  path: string,
  pattern: string,
  replacement: string,
  flags?: string,
): { path: string; matches: number; diff: string } {
  const norm = normalizePath(path);
  const data = files.get(norm);
  if (!data) throw new Error(`No such file: ${norm}`);
  const text = new TextDecoder().decode(data);
  let re: RegExp;
  try {
    re = new RegExp(pattern, flags ?? "g");
  } catch (err) {
    throw new Error(`invalid regex: ${(err as Error).message}`);
  }
  let matches = 0;
  const next = text.replace(re, (...args) => {
    matches++;
    // Handle $1, $2 capture groups manually because we use the replacer fn
    // (which disables String.prototype.replace's automatic substitution).
    return expandReplacement(replacement, args);
  });
  const nextBytes = new TextEncoder().encode(next);
  files.set(norm, nextBytes);
  mirrorWrite(norm, nextBytes);
  notify();
  return {
    path: norm,
    matches,
    diff: unifiedDiff(norm, text, next),
  };
}

function expandReplacement(template: string, args: unknown[]): string {
  // args = [match, p1, p2, ..., offset, string, groups?]
  // Find which args are capture groups (skip last 2-3 entries).
  const tail = args[args.length - 1];
  const hasGroupsObject = tail !== null && typeof tail === "object";
  const groupEnd = args.length - (hasGroupsObject ? 3 : 2);
  return template.replace(/\$(\$|&|\d+|<([^>]+)>)/g, (_m, what, namedGroup) => {
    if (what === "$") return "$";
    if (what === "&") return String(args[0] ?? "");
    if (namedGroup) {
      const groups = (tail ?? {}) as Record<string, string | undefined>;
      return groups[namedGroup] ?? "";
    }
    const idx = Number(what);
    if (idx >= 1 && idx < groupEnd) {
      const v = args[idx];
      return typeof v === "string" ? v : "";
    }
    return "";
  });
}

export function updateFileLines(
  path: string,
  startLine: number,
  endLine: number,
  replacement: string,
): {
  path: string;
  linesBefore: number;
  linesAfter: number;
  diff: string;
} {
  if (!Number.isInteger(startLine) || !Number.isInteger(endLine)) {
    throw new Error("start_line and end_line must be integers");
  }
  const norm = normalizePath(path);
  const data = files.get(norm);
  if (!data) throw new Error(`No such file: ${norm}`);
  const text = new TextDecoder().decode(data);
  const lines = text.split("\n");
  if (startLine < 1 || endLine < startLine || endLine > lines.length) {
    throw new Error(
      `invalid line range ${startLine}..${endLine} for file with ${lines.length} lines`,
    );
  }
  const replLines = replacement.split("\n");
  const next = [
    ...lines.slice(0, startLine - 1),
    ...replLines,
    ...lines.slice(endLine),
  ].join("\n");
  const nextBytes = new TextEncoder().encode(next);
  files.set(norm, nextBytes);
  mirrorWrite(norm, nextBytes);
  notify();
  return {
    path: norm,
    linesBefore: endLine - startLine + 1,
    linesAfter: replLines.length,
    diff: unifiedDiff(norm, text, next),
  };
}

// FNV-1a 32-bit hash; cheap and good enough for change detection.
function hashBytes(data: Uint8Array): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < data.length; i++) {
    h ^= data[i]!;
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

export function snapshot(): Map<string, number> {
  const out = new Map<string, number>();
  for (const [path, data] of files) out.set(path, hashBytes(data));
  return out;
}

export function diffSnapshot(
  before: Map<string, number>,
  after: Map<string, number>,
): WorkspaceDiff {
  const added: string[] = [];
  const modified: string[] = [];
  const removed: string[] = [];
  for (const [path, hash] of after) {
    const prev = before.get(path);
    if (prev === undefined) added.push(path);
    else if (prev !== hash) modified.push(path);
  }
  for (const [path] of before) {
    if (!after.has(path)) removed.push(path);
  }
  added.sort();
  modified.sort();
  removed.sort();
  return { added, modified, removed };
}

// --- For Pyodide MEMFS sync ---

export function getAll(): Map<string, Uint8Array> {
  return new Map(files);
}

export function setAll(entries: Map<string, Uint8Array>): void {
  // Compute the per-file diff before replacing so we mirror only what
  // actually changed to disk — Python rounds-trip the entire workspace map
  // through here on every run_python call, but typically only touches a few
  // files.
  const before = snapshot();
  files.clear();
  for (const [k, v] of entries) files.set(k, v);
  const after = snapshot();
  const d = diffSnapshot(before, after);
  for (const p of d.added) mirrorWrite(p, files.get(p)!);
  for (const p of d.modified) mirrorWrite(p, files.get(p)!);
  for (const p of d.removed) mirrorDelete(p);
  notify();
}

export function getBytes(path: string): Uint8Array | undefined {
  try {
    return files.get(normalizePath(path));
  } catch {
    return undefined;
  }
}

export function getDownload(path: string): { blob: Blob; name: string } {
  const norm = normalizePath(path);
  const data = files.get(norm);
  if (!data) throw new Error(`No such file: ${norm}`);
  return {
    blob: new Blob([data], { type: inferMime(norm) }),
    name: norm.split("/").pop()!,
  };
}

/**
 * Save a workspace file to a user-chosen location via Tauri's native dialog.
 * Returns the absolute path written, or null if the user cancelled.
 */
export async function saveFileAs(path: string): Promise<string | null> {
  const norm = normalizePath(path);
  const data = files.get(norm);
  if (!data) throw new Error(`No such file: ${norm}`);
  const suggested = norm.split("/").pop()!;

  const { save } = await import("@tauri-apps/plugin-dialog");
  const { writeFile: fsWriteFile } = await import("@tauri-apps/plugin-fs");

  const dest = await save({
    defaultPath: suggested,
    title: `Save ${suggested}`,
  });
  if (!dest) return null;

  await fsWriteFile(dest, data);
  return dest;
}

export function clear(): void {
  files.clear();
  notify();
}

export function size(): number {
  return files.size;
}

export function totalBytes(): number {
  let total = 0;
  for (const data of files.values()) total += data.byteLength;
  return total;
}

/** Reset module-level singleton state. Tests only — never call from app code. */
export function _resetForTests(): void {
  files.clear();
  currentThreadId = null;
  switchEpoch = 0;
  subscribers.clear();
}
