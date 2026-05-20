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
    return {
      ...attachment,
      status: { type: "complete" },
      content: [
        {
          type: "text",
          text:
            `[Uploaded \`${path}\` (${formatBytes(size)})]\n` +
            `Use the \`read_file\`, \`list_files\`, or \`run_python\` tools to inspect or process it.`,
        },
      ],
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
