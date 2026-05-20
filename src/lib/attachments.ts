import type {
  AttachmentAdapter,
  CompleteAttachment,
  PendingAttachment,
} from "@assistant-ui/react";

import * as ws from "./workspace";

const TEXT_EXTENSIONS = [
  ".txt", ".md", ".markdown", ".mdx",
  ".json", ".jsonl", ".jsonc",
  ".yaml", ".yml", ".toml", ".ini", ".env",
  ".csv", ".tsv", ".xml", ".html", ".htm", ".css", ".svg",
  ".js", ".mjs", ".cjs", ".jsx", ".ts", ".tsx",
  ".py", ".pyi", ".rb", ".go", ".rs", ".java", ".kt", ".swift",
  ".c", ".h", ".cpp", ".hpp", ".cc", ".cs",
  ".sh", ".bash", ".zsh", ".fish",
  ".sql", ".graphql", ".gql", ".proto",
  ".log", ".diff", ".patch", ".gitignore",
];

// ≈ 10K tokens at the very rough 4-char-per-token rule. We err on the
// generous side here because Anthropic's tokenizer is a bit denser than that
// for English prose but sparser for code; either way 40K chars is a sane
// ceiling for "drop a file into the prompt" without nuking the context.
const MAX_INLINE_CHARS = 40_000;

const readAsArrayBuffer = (file: File) =>
  new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(file);
  });

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function looksLikeText(bytes: Uint8Array, mime: string): boolean {
  if (mime.startsWith("text/")) return true;
  if (
    mime === "application/json" ||
    mime === "application/xml" ||
    mime === "application/yaml" ||
    mime === "application/toml" ||
    mime === "application/sql" ||
    mime === "image/svg+xml"
  ) {
    return true;
  }
  // Fallback: peek at the first 8 KB for NUL bytes (binary indicator).
  const sample = bytes.subarray(0, Math.min(bytes.length, 8192));
  for (let i = 0; i < sample.length; i++) {
    if (sample[i] === 0) return false;
  }
  return true;
}

const LANG_BY_EXT: Record<string, string> = {
  py: "python", js: "javascript", mjs: "javascript", cjs: "javascript",
  ts: "typescript", tsx: "tsx", jsx: "jsx",
  json: "json", jsonl: "jsonl", jsonc: "json",
  yml: "yaml", yaml: "yaml", toml: "toml",
  sh: "bash", bash: "bash", zsh: "bash", fish: "bash",
  rs: "rust", go: "go", java: "java", kt: "kotlin", swift: "swift",
  c: "c", h: "c", cpp: "cpp", hpp: "cpp", cc: "cpp", cs: "csharp",
  rb: "ruby", sql: "sql", graphql: "graphql", gql: "graphql",
  csv: "csv", tsv: "tsv",
  md: "markdown", markdown: "markdown", mdx: "markdown",
  html: "html", htm: "html", xml: "xml", css: "css", svg: "xml",
  diff: "diff", patch: "diff", log: "",
};

function inferLang(name: string): string {
  const dot = name.lastIndexOf(".");
  if (dot < 0) return "";
  return LANG_BY_EXT[name.slice(dot + 1).toLowerCase()] ?? "";
}

/**
 * Walk text by lines accumulating up to `MAX_INLINE_CHARS`. Always cuts at a
 * line boundary unless the very first line already busts the budget, in
 * which case it's truncated mid-line (rare — minified JSON or similar).
 *
 * Returns `cutLine` as the 1-based line number AFTER which we stopped, so a
 * caller can suggest `read_file(start_line=cutLine+1)` to fetch the rest.
 */
export function truncateForPrompt(text: string): {
  shown: string;
  cutLine: number;
  totalLines: number;
  truncated: boolean;
} {
  const lines = text.split("\n");
  const totalLines = lines.length;
  let chars = 0;
  let cut = 0;
  for (; cut < lines.length; cut++) {
    const len = lines[cut]!.length + 1; // +1 for the newline
    if (chars + len > MAX_INLINE_CHARS) break;
    chars += len;
  }
  if (cut === totalLines) {
    return { shown: text, cutLine: totalLines, totalLines, truncated: false };
  }
  if (cut === 0) {
    // Single line longer than the whole budget — keep what fits, mark cut.
    return {
      shown: lines[0]!.slice(0, MAX_INLINE_CHARS) + "…[line cut]",
      cutLine: 0,
      totalLines,
      truncated: true,
    };
  }
  return {
    shown: lines.slice(0, cut).join("\n"),
    cutLine: cut,
    totalLines,
    truncated: true,
  };
}

export class TextFileAttachmentAdapter implements AttachmentAdapter {
  public accept = [
    "text/*",
    "application/json",
    "application/xml",
    "application/yaml",
    "application/toml",
    ...TEXT_EXTENSIONS,
  ].join(",");

  public async add({ file }: { file: File }): Promise<PendingAttachment> {
    return {
      id: `${file.name}-${file.size}-${file.lastModified}`,
      type: "document",
      name: file.name,
      contentType: file.type || "text/plain",
      file,
      status: { type: "requires-action", reason: "composer-send" },
    };
  }

  public async send(attachment: PendingAttachment): Promise<CompleteAttachment> {
    const buf = await readAsArrayBuffer(attachment.file);
    const bytes = new Uint8Array(buf);
    // Land in the workspace so file tools and run_python can use it.
    const { path, size } = ws.writeFile(attachment.name, bytes);

    const mime = attachment.contentType || "";
    const isText = looksLikeText(bytes, mime);

    let body: string;
    if (!isText) {
      body =
        `[Uploaded \`${path}\` (${formatBytes(size)}, binary — content not inlined). ` +
        `Use \`run_python\` (PIL, base64, etc.) to process it.]`;
    } else {
      const full = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
      const { shown, cutLine, totalLines, truncated } = truncateForPrompt(full);
      const lang = inferLang(attachment.name);

      const header =
        `[Uploaded \`${path}\` (${formatBytes(size)}, ${totalLines} ` +
        `line${totalLines === 1 ? "" : "s"})]`;
      const fence = `\`\`\`${lang}\n${shown}\n\`\`\``;
      const footer = truncated
        ? `\n\n[Truncated at line ${cutLine} of ${totalLines} (~10K token cap). ` +
          `Call \`read_file({"path":"${path}","start_line":${cutLine + 1}})\` for the rest.]`
        : "";
      body = `${header}\n\n${fence}${footer}`;
    }

    return {
      ...attachment,
      status: { type: "complete" },
      content: [{ type: "text", text: body }],
    };
  }

  public async remove(attachment: { name: string }): Promise<void> {
    try {
      if (ws.exists(attachment.name)) ws.deleteFile(attachment.name);
    } catch {
      // best-effort cleanup
    }
  }
}
