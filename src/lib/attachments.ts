import type {
  AttachmentAdapter,
  CompleteAttachment,
  PendingAttachment,
} from "@assistant-ui/react";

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

const readAsText = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsText(file);
  });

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
    const text = await readAsText(attachment.file);
    return {
      ...attachment,
      status: { type: "complete" },
      content: [
        {
          type: "text",
          text: `<attachment name="${attachment.name}">\n${text}\n</attachment>`,
        },
      ],
    };
  }

  public async remove(): Promise<void> {}
}
