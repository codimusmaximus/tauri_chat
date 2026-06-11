// Import pipeline: every file the user adds (Files / Folder pickers) passes
// through here. Per file we compute identity + descriptive metadata and
// append a row to /_meta/imports.csv — a tamper-evident inventory of what
// entered the workspace, from where, and with which hash (the forensics
// chain-of-custody starting point; also what the model uses for integrity
// checks instead of re-hashing).

import * as ws from "./workspace";

export type ImportedMeta = {
  importedAt: string;
  path: string;
  size: number;
  mimeType: string;
  sha256: string;
  /** Absolute source path on the host filesystem. */
  source: string;
  /** Type-specific extras, e.g. "1920x1080" for images. */
  extra: string;
};

export const MANIFEST_PATH = "/_meta/imports.csv";
const HEADER = "imported_at,path,size,mime,sha256,source,extra";

async function sha256Hex(data: Uint8Array): Promise<string> {
  // Copy: `data` may be a view into a larger buffer.
  const digest = await crypto.subtle.digest("SHA-256", data.slice());
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function imageDimensions(data: Uint8Array, mime: string): Promise<string> {
  if (!mime.startsWith("image/") || typeof createImageBitmap !== "function") return "";
  try {
    const bmp = await createImageBitmap(new Blob([data], { type: mime }));
    const out = `${bmp.width}x${bmp.height}`;
    bmp.close();
    return out;
  } catch {
    return "";
  }
}

function csvField(value: string | number): string {
  const s = String(value);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function toRow(m: ImportedMeta): string {
  return [m.importedAt, m.path, m.size, m.mimeType, m.sha256, m.source, m.extra]
    .map(csvField)
    .join(",");
}

/** Append import records to the manifest (created with header on first use). */
export function appendManifest(metas: ImportedMeta[]): void {
  if (metas.length === 0) return;
  const rows = metas.map(toRow).join("\n");
  const existing = ws.exists(MANIFEST_PATH) ? ws.readFile(MANIFEST_PATH).trimEnd() : "";
  const content = existing ? `${existing}\n${rows}\n` : `${HEADER}\n${rows}\n`;
  ws.writeFile(MANIFEST_PATH, content);
}

/**
 * Write one file into the workspace and produce its metadata record.
 * Callers collect the records and pass them to appendManifest() in one go.
 */
export async function importFile(
  workspacePath: string,
  data: Uint8Array,
  source: string,
): Promise<ImportedMeta> {
  const written = ws.writeFile(workspacePath, data);
  const mimeType = ws.inferMime(written.path);
  const [sha256, extra] = await Promise.all([
    sha256Hex(data),
    imageDimensions(data, mimeType),
  ]);
  return {
    importedAt: new Date().toISOString(),
    path: written.path,
    size: written.size,
    mimeType,
    sha256,
    source,
    extra,
  };
}
