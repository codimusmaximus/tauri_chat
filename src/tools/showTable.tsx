import {
  makeAssistantTool,
  makeAssistantToolUI,
} from "@assistant-ui/react";
import { ExternalLink, Table as TableIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { parseCsv } from "@/lib/csv";
import * as ws from "@/lib/workspace";
import { llmOpenInPanel, userOpenInPanel } from "@/workspace/host";

type Args = { path: string; max_rows?: number };
type Result = {
  path: string;
  header: string[];
  /** Small sample for the model's context; the user sees the full file in
   * the workspace panel. */
  rows: string[][];
  total_rows: number;
  truncated: boolean;
  opened_in_panel: boolean;
};

// Rows echoed back to the model — context, not presentation. The panel
// renders the full file.
const SAMPLE_ROWS = 20;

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
        "Maximum number of sample rows returned to you (default 20). The user always sees the full table.",
    },
  },
  required: ["path"],
  additionalProperties: false,
} as const;

export const ShowTableTool = makeAssistantTool<Args, Result>({
  type: "frontend",
  toolName: "show_table",
  description:
    "Display a CSV file from the workspace in the side panel's table viewer (sortable, filterable, full row count — no truncation for the user). " +
    "A compact card appears in the chat. The tool result echoes the header plus a small row sample for your own context. " +
    "For computation or transformation, use run_python instead — this tool is presentation-only.",
  parameters: PARAMETERS as never,
  execute: async ({ path, max_rows }) => {
    const limit =
      typeof max_rows === "number" && max_rows > 0 ? Math.min(max_rows, 200) : SAMPLE_ROWS;
    const text = ws.readFile(path);
    const all = parseCsv(text, Number.MAX_SAFE_INTEGER);
    const opened = llmOpenInPanel(path, { viewerId: "table" });
    return {
      path: ws.normalizePath(path),
      header: all.header,
      rows: all.rows.slice(0, limit),
      total_rows: all.rows.length,
      truncated: all.rows.length > limit,
      opened_in_panel: opened,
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
        <div className="flex items-center gap-2 px-3 py-2 text-xs">
          <TableIcon className="size-3.5 shrink-0 text-muted-foreground" />
          {path && (
            <span className="min-w-0 flex-1 truncate font-mono">
              {result?.path ?? path}
            </span>
          )}
          {result && (
            <span className="shrink-0 text-muted-foreground">
              {result.total_rows.toLocaleString()} rows
            </span>
          )}
          {running && (
            <span className="ml-auto shrink-0 text-[10px] uppercase tracking-wide text-amber-500">
              loading
            </span>
          )}
          {!running && !isError && result && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="ml-auto h-6 shrink-0 gap-1 px-2 text-[11px]"
              onClick={() => userOpenInPanel(result.path, { viewerId: "table" })}
            >
              <ExternalLink className="size-3" />
              Open
            </Button>
          )}
        </div>
        {isError && (
          <pre className="border-t bg-destructive/10 px-3 py-2 text-xs whitespace-pre-wrap text-destructive">
            {typeof result === "string" ? result : JSON.stringify(result)}
          </pre>
        )}
      </div>
    );
  },
});
