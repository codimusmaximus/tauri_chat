import {
  makeAssistantTool,
  makeAssistantToolUI,
} from "@assistant-ui/react";
import { Table as TableIcon } from "lucide-react";

import { CsvTable } from "@/components/csv-table";
import { parseCsv } from "@/lib/csv";
import * as ws from "@/lib/workspace";

type Args = { path: string; max_rows?: number };
type Result = {
  path: string;
  header: string[];
  rows: string[][];
  total_rows: number;
  truncated: boolean;
};

const PARAMETERS = {
  type: "object",
  properties: {
    path: {
      type: "string",
      description:
        "Workspace path to a CSV file, e.g. 'sales.csv'. The file must already exist in the workspace (create it with run_python or write_file first).",
    },
    max_rows: {
      type: "integer",
      description:
        "Maximum number of data rows to render (header excluded). Defaults to 200. Use a smaller value for very wide tables.",
    },
  },
  required: ["path"],
  additionalProperties: false,
} as const;

export const ShowTableTool = makeAssistantTool<Args, Result>({
  type: "frontend",
  toolName: "show_table",
  description:
    "Render a CSV file from the workspace as an HTML table in the chat. Use this to surface tabular data to the user. " +
    "The file is read at call time and rendered with a sticky header. " +
    "For computation or transformation, use run_python instead — this tool is presentation-only.",
  parameters: PARAMETERS as never,
  execute: async ({ path, max_rows }) => {
    const limit = typeof max_rows === "number" && max_rows > 0 ? max_rows : 200;
    const text = ws.readFile(path);
    const parsed = parseCsv(text, limit);
    return {
      path: ws.normalizePath(path),
      header: parsed.header,
      rows: parsed.rows,
      total_rows: parsed.rows.length,
      truncated: parsed.truncated,
    };
  },
});

export const ShowTableToolUI = makeAssistantToolUI<Args, Result>({
  toolName: "show_table",
  render: ({ args, result, isError, status }) => {
    const path = args?.path ?? "";
    const running = status.type === "running";

    return (
      <div className="my-2 rounded-lg border bg-card text-card-foreground">
        <div className="flex items-center gap-2 border-b px-3 py-2 text-xs font-medium">
          <TableIcon className="size-3.5 text-muted-foreground" />
          <span>show_table</span>
          {path && (
            <span className="font-mono text-muted-foreground">{path}</span>
          )}
          {running && (
            <span className="ml-auto text-[10px] uppercase tracking-wide text-amber-500">
              loading
            </span>
          )}
        </div>
        {isError && (
          <pre className="bg-destructive/10 px-3 py-2 text-xs whitespace-pre-wrap text-destructive">
            {typeof result === "string" ? result : JSON.stringify(result)}
          </pre>
        )}
        {!isError && result && <TablePreview result={result} />}
      </div>
    );
  },
});

function TablePreview({ result }: { result: Result }) {
  return (
    <CsvTable
      header={result.header}
      rows={result.rows}
      truncated={result.truncated}
    />
  );
}
