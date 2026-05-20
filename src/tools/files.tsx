import { makeAssistantTool } from "@assistant-ui/react";

import * as ws from "@/lib/workspace";

function wrap<T>(fn: () => T): T | { error: string } {
  try {
    return fn();
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

// ---------- list_files ----------

export const ListFilesTool = makeAssistantTool<
  Record<string, never>,
  { files: ws.FileEntry[] } | { error: string }
>({
  type: "frontend",
  toolName: "list_files",
  description:
    "List every file currently in the workspace with its absolute path, byte size, and mime type. " +
    "The workspace is the same filesystem run_python sees (cwd is /). " +
    "Call this before reading or processing files so you know what's there.",
  parameters: {
    type: "object",
    properties: {},
    additionalProperties: false,
  } as never,
  execute: async () => wrap(() => ({ files: ws.listFiles() })),
});

// ---------- read_file ----------

type ReadFileArgs = {
  path: string;
  start_line?: number;
  end_line?: number;
};

export const ReadFileTool = makeAssistantTool<
  ReadFileArgs,
  { path: string; content: string } | { error: string }
>({
  type: "frontend",
  toolName: "read_file",
  description:
    "Return the contents of a workspace file as text. " +
    "Optional `start_line` and `end_line` (both 1-based, inclusive) let you read just part of a large file. " +
    "If a file is binary the result may be garbled — prefer run_python for binary data.",
  parameters: {
    type: "object",
    properties: {
      path: { type: "string", description: "File path, e.g. 'sales.csv'." },
      start_line: {
        type: "integer",
        description: "1-based first line to include (inclusive). Default 1.",
      },
      end_line: {
        type: "integer",
        description:
          "1-based last line to include (inclusive). Default last line.",
      },
    },
    required: ["path"],
    additionalProperties: false,
  } as never,
  execute: async ({ path, start_line, end_line }) =>
    wrap(() => ({
      path: ws.normalizePath(path),
      content: ws.readFile(path, { startLine: start_line, endLine: end_line }),
    })),
});

// ---------- write_file ----------

type WriteFileArgs = { path: string; content: string };

export const WriteFileTool = makeAssistantTool<
  WriteFileArgs,
  { path: string; size: number } | { error: string }
>({
  type: "frontend",
  toolName: "write_file",
  description:
    "Create or overwrite a workspace file with the given text content. " +
    "Use this for small text/JSON artifacts you generate directly; for anything binary or computed, use run_python.",
  parameters: {
    type: "object",
    properties: {
      path: { type: "string" },
      content: { type: "string" },
    },
    required: ["path", "content"],
    additionalProperties: false,
  } as never,
  execute: async ({ path, content }) => wrap(() => ws.writeFile(path, content)),
});

// ---------- delete_file ----------

type DeleteFileArgs = { path: string };

export const DeleteFileTool = makeAssistantTool<
  DeleteFileArgs,
  { path: string; deleted: true } | { error: string }
>({
  type: "frontend",
  toolName: "delete_file",
  description: "Remove a file from the workspace. Errors if it doesn't exist.",
  parameters: {
    type: "object",
    properties: { path: { type: "string" } },
    required: ["path"],
    additionalProperties: false,
  } as never,
  execute: async ({ path }) =>
    wrap(() => {
      ws.deleteFile(path);
      return { path: ws.normalizePath(path), deleted: true };
    }),
});

// ---------- update_file_regex ----------

type UpdateRegexArgs = {
  path: string;
  pattern: string;
  replacement: string;
  flags?: string;
};

export const UpdateFileRegexTool = makeAssistantTool<
  UpdateRegexArgs,
  | { path: string; matches: number; diff: string }
  | { error: string }
>({
  type: "frontend",
  toolName: "update_file_regex",
  description:
    "Apply a JavaScript regex substitution to a workspace file. " +
    "`replacement` supports $1, $2, $& and named groups $<name>. " +
    "`flags` defaults to 'g'. " +
    "Returns the number of replacements made plus a unified diff (1 line of context above and below each change) so you can verify the result.",
  parameters: {
    type: "object",
    properties: {
      path: { type: "string" },
      pattern: { type: "string", description: "JavaScript regex source." },
      replacement: { type: "string" },
      flags: {
        type: "string",
        description: "Regex flags, e.g. 'g', 'gm', 'gi'. Default 'g'.",
      },
    },
    required: ["path", "pattern", "replacement"],
    additionalProperties: false,
  } as never,
  execute: async ({ path, pattern, replacement, flags }) =>
    wrap(() => ws.updateFileRegex(path, pattern, replacement, flags)),
});

// ---------- update_file_lines ----------

type UpdateLinesArgs = {
  path: string;
  start_line: number;
  end_line: number;
  replacement: string;
};

export const UpdateFileLinesTool = makeAssistantTool<
  UpdateLinesArgs,
  | { path: string; linesBefore: number; linesAfter: number; diff: string }
  | { error: string }
>({
  type: "frontend",
  toolName: "update_file_lines",
  description:
    "Replace lines [start_line .. end_line] of a workspace file (both 1-based, inclusive) with `replacement`. " +
    "Replacement may contain newlines (multi-line replacement). To insert without removing, set start_line = end_line and prepend the original line. " +
    "Returns a unified diff (1 line of context above and below) so you can verify the change is what you intended.",
  parameters: {
    type: "object",
    properties: {
      path: { type: "string" },
      start_line: { type: "integer" },
      end_line: { type: "integer" },
      replacement: { type: "string" },
    },
    required: ["path", "start_line", "end_line", "replacement"],
    additionalProperties: false,
  } as never,
  execute: async ({ path, start_line, end_line, replacement }) =>
    wrap(() => ws.updateFileLines(path, start_line, end_line, replacement)),
});

export const FILE_TOOLS = [
  ListFilesTool,
  ReadFileTool,
  WriteFileTool,
  DeleteFileTool,
  UpdateFileRegexTool,
  UpdateFileLinesTool,
] as const;
