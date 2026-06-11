import {
  makeAssistantTool,
  makeAssistantToolUI,
} from "@assistant-ui/react";
import { ExternalLink, PanelRight } from "lucide-react";

import { Button } from "@/components/ui/button";
import * as ws from "@/lib/workspace";
import { llmOpenInPanel, userOpenInPanel } from "@/workspace/host";

type Args = { path: string; viewer?: string };
type Result = { path: string; opened_in_panel: boolean };

const PARAMETERS = {
  type: "object",
  properties: {
    path: {
      type: "string",
      description: "Workspace path of the file to display, e.g. 'notes/Jonas Berg.md'.",
    },
    viewer: {
      type: "string",
      enum: ["table", "markdown", "graph", "html", "file"],
      description:
        "Optional viewer override. Default: best match for the file type (csv→table, md→markdown note with wikilinks, *.graph.json→graph, html→sandboxed page, anything else→file/hex). " +
        "Pass 'graph' with any .md path to show the whole notes network instead of the note text.",
    },
  },
  required: ["path"],
  additionalProperties: false,
} as const;

export const OpenInPanelTool = makeAssistantTool<Args, Result>({
  type: "frontend",
  toolName: "open_in_panel",
  description:
    "Display any workspace file in the side panel: markdown notes (rendered with [[wikilinks]] + backlinks), images, text, HTML, or binaries (hex). " +
    "Use it to put what you're talking about on the user's screen — e.g. after writing a note or generating an image. " +
    "For CSVs prefer show_table; for new HTML artifacts prefer show_html. " +
    "If the user is navigating the panel themselves, the open may be deferred to the card in chat — that's expected, don't retry.",
  parameters: PARAMETERS as never,
  execute: async ({ path, viewer }) => {
    const opened = llmOpenInPanel(path, { viewerId: viewer });
    return { path: ws.normalizePath(path), opened_in_panel: opened };
  },
});

export const OpenInPanelToolUI = makeAssistantToolUI<Args, Result>({
  toolName: "open_in_panel",
  render: ({ args, result, isError, status }) => {
    const running = status.type === "running";
    const path = result?.path ?? args?.path ?? "";
    return (
      <div className="my-2 rounded-lg border bg-card text-card-foreground">
        <div className="flex items-center gap-2 px-3 py-2 text-xs">
          <PanelRight className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate font-mono">{path}</span>
          {running && (
            <span className="ml-auto shrink-0 text-[10px] uppercase tracking-wide text-amber-500">
              opening
            </span>
          )}
          {!running && !isError && result && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="ml-auto h-6 shrink-0 gap-1 px-2 text-[11px]"
              onClick={() => userOpenInPanel(result.path, { viewerId: args?.viewer })}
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
