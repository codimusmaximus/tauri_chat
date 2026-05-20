// Mirrors the in-memory workspace to disk under
// `$APPDATA/com.bakos.aiplayground/workspace/`. Loaded once on app startup;
// every mutation (writeFile, deleteFile, run_python diff, ...) gets mirrored
// here so files survive reload.
//
// Path mapping: workspace path "/sales.csv" → disk path "workspace/sales.csv"
// (relative to BaseDirectory.AppData). Subdirectories are created as needed.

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

function diskPath(wsPath: string): string {
  // wsPath always starts with "/"; strip it so we end up with "workspace/foo".
  return `${ROOT}${wsPath}`;
}

function parentDir(path: string): string | null {
  const slash = path.lastIndexOf("/");
  if (slash <= 0) return null;
  return path.slice(0, slash);
}

export async function loadAllFromDisk(): Promise<Map<string, Uint8Array>> {
  const out = new Map<string, Uint8Array>();
  const rootExists = await fsExists(ROOT, baseDir);
  if (!rootExists) {
    await mkdir(ROOT, { ...baseDir, recursive: true });
    return out;
  }
  await walk(ROOT, out);
  return out;
}

async function walk(
  dir: string,
  acc: Map<string, Uint8Array>,
): Promise<void> {
  const entries = await readDir(dir, baseDir);
  for (const entry of entries) {
    const sub = `${dir}/${entry.name}`;
    if (entry.isDirectory) {
      await walk(sub, acc);
    } else if (entry.isFile) {
      const data = await fsReadFile(sub, baseDir);
      // Convert "workspace/foo/bar.csv" → "/foo/bar.csv".
      const wsPath = sub.slice(ROOT.length);
      acc.set(wsPath, data);
    }
  }
}

export async function persistFile(
  wsPath: string,
  data: Uint8Array,
): Promise<void> {
  const dp = diskPath(wsPath);
  const parent = parentDir(dp);
  if (parent && parent !== ROOT) {
    await mkdir(parent, { ...baseDir, recursive: true });
  }
  await fsWriteFile(dp, data, baseDir);
}

export async function unlinkFile(wsPath: string): Promise<void> {
  const dp = diskPath(wsPath);
  try {
    await fsRemove(dp, baseDir);
  } catch {
    // Best-effort: the file might already be gone.
  }
}
