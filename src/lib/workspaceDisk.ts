// Per-thread workspace mirror on disk under
// `$APPDATA/com.bakos.aiplayground/workspace/<threadId>/`. Each chat thread
// owns an isolated tree; switching threads loads that thread's files into
// memory via `loadAllFromDisk(threadId)`.
//
// Path mapping: workspace path "/sales.csv" for thread "t-123"
// → disk path "workspace/t-123/sales.csv" (relative to BaseDirectory.AppData).

import {
  BaseDirectory,
  exists as fsExists,
  mkdir,
  readDir,
  readFile as fsReadFile,
  remove as fsRemove,
  writeFile as fsWriteFile,
} from "@tauri-apps/plugin-fs";

const ROOT = "workspace";
const baseDir = { baseDir: BaseDirectory.AppData };

function threadRoot(threadId: string): string {
  // threadId is an opaque slug from the thread store. Strip any slashes to be
  // defensive — a stray "/" would break the workspace/thread boundary.
  const safe = threadId.replace(/[\\/]/g, "_");
  return `${ROOT}/${safe}`;
}

function diskPath(threadId: string, wsPath: string): string {
  // wsPath always starts with "/"; concat after threadRoot.
  return `${threadRoot(threadId)}${wsPath}`;
}

function parentDir(path: string): string | null {
  const slash = path.lastIndexOf("/");
  if (slash <= 0) return null;
  return path.slice(0, slash);
}

async function ensureRoot(): Promise<void> {
  if (!(await fsExists(ROOT, baseDir))) {
    await mkdir(ROOT, { ...baseDir, recursive: true });
  }
}

export async function loadAllFromDisk(
  threadId: string,
): Promise<Map<string, Uint8Array>> {
  await ensureRoot();
  const out = new Map<string, Uint8Array>();
  const root = threadRoot(threadId);
  if (!(await fsExists(root, baseDir))) {
    await mkdir(root, { ...baseDir, recursive: true });
    return out;
  }
  await walk(root, root, out);
  return out;
}

async function walk(
  base: string,
  dir: string,
  acc: Map<string, Uint8Array>,
): Promise<void> {
  const entries = await readDir(dir, baseDir);
  for (const entry of entries) {
    const sub = `${dir}/${entry.name}`;
    if (entry.isDirectory) {
      await walk(base, sub, acc);
    } else if (entry.isFile) {
      const data = await fsReadFile(sub, baseDir);
      // Strip "workspace/<threadId>" → "/foo/bar.csv".
      const wsPath = sub.slice(base.length);
      acc.set(wsPath, data);
    }
  }
}

export async function persistFile(
  threadId: string,
  wsPath: string,
  data: Uint8Array,
): Promise<void> {
  const dp = diskPath(threadId, wsPath);
  const parent = parentDir(dp);
  if (parent) {
    await mkdir(parent, { ...baseDir, recursive: true });
  }
  await fsWriteFile(dp, data, baseDir);
}

export async function unlinkFile(
  threadId: string,
  wsPath: string,
): Promise<void> {
  const dp = diskPath(threadId, wsPath);
  try {
    await fsRemove(dp, baseDir);
  } catch {
    // Best-effort: the file might already be gone.
  }
}

/** Recursively delete the per-thread workspace directory. Called when a
 * thread itself is deleted. */
export async function deleteThreadWorkspace(threadId: string): Promise<void> {
  const root = threadRoot(threadId);
  try {
    if (await fsExists(root, baseDir)) {
      await fsRemove(root, { ...baseDir, recursive: true });
    }
  } catch (err) {
    console.error("[workspaceDisk] deleteThreadWorkspace failed", err);
  }
}
