// THE display tool. Viewer ids, usage notes, and content samples all come
// from the extension registry — adding a viewer extension extends this
// tool's schema and description automatically, no tool changes needed.

import {
  makeAssistantTool,
  makeAssistantToolUI,
} from "@assistant-ui/react";
import { ExternalLink, PanelRight } from "lucide-react";

import { Button } from "@/components/ui/button";
import * as ws from "@/lib/workspace";
import { host, llmOpenInPanel, userOpenInPanel } from "@/workspace/host";
import { allViewers, pickViewer } from "@/workspace/registry";

type Args = {
  path: string;
  viewer?: string;
  options?: Record<string, unknown>;
};
type Result = {
  path: string;
  viewer?: string;
  opened_in_panel: boolean;
  sample?: unknown;
};

const VIEWERS = allViewers();

const VIEWER_NOTES = VIEWERS.filter((v) => v.modelHint)
  .map((v) => `- ${v.id}: ${v.modelHint}`)
  .join("\n");

const DESCRIPTION =
  "Display a workspace file in the side panel — the user's screen. The best viewer for the file type is chosen automatically; " +
  "pass `viewer` to override and `options` to configure it (viewer-specific, see notes below). " +
  "Some viewers echo a small content sample back to you as `sample` — context for you; the user always sees the full file. " +
  "Use this to put what you're talking about on screen — after writing a note, a report, a CSV, or generating an image. " +
  "Presentation only: it never changes files. " +
  "If the user is navigating the panel themselves, the open may be deferred to a card in chat — that's expected, don't retry.\n\n" +
  "Viewer notes:\n" +
  VIEWER_NOTES;

const PARAMETERS = {
  type: "object",
  properties: {
    path: {
      type: "string",
      description: "Workspace path of the file to display, e.g. 'notes/Jonas Berg.md'.",
    },
    viewer: {
      type: "string",
      enum: VIEWERS.map((v) => v.id),
      description:
        "Optional viewer override. Default: best match for the file type.",
    },
    options: {
      type: "object",
      description:
        "Viewer-specific options (see the viewer notes in this tool's description), e.g. { role_col: 'sender' } for the chat viewer.",
    },
  },
  required: ["path"],
  additionalProperties: false,
} as const;

export const OpenInPanelTool = makeAssistantTool<Args, Result>({
  type: "frontend",
  toolName: "open_in_panel",
  description: DESCRIPTION,
  parameters: PARAMETERS as never,
  execute: async ({ path, viewer, options }) => {
    const norm = ws.normalizePath(path);
    const meta = ws.listFiles().find((f) => f.path === norm);
    if (!meta) throw new Error(`No such file: ${norm}`);
    // Resolve the viewer that will render (explicit override or best bid)
    // so its sample hook can echo content back to the model. The panel
    // entry itself keeps only the explicit override — with no override the
    // highest bidder is re-resolved at render time, as before.
    const chosen = pickViewer(meta, viewer);
    const opened = llmOpenInPanel(norm, { viewerId: viewer, options });
    let sample: unknown;
    if (chosen?.sample) {
      try {
        sample = chosen.sample(norm, host, options);
      } catch {
        // No sample is fine — the open itself succeeded.
      }
    }
    return {
      path: norm,
      viewer: chosen?.id,
      opened_in_panel: opened,
      ...(sample !== undefined ? { sample } : {}),
    };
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
          {result?.viewer && (
            <span className="shrink-0 text-muted-foreground">{result.viewer}</span>
          )}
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
              onClick={() =>
                userOpenInPanel(result.path, {
                  viewerId: args?.viewer,
                  options: args?.options,
                })
              }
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
