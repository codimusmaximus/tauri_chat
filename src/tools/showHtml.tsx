import {
  makeAssistantTool,
  makeAssistantToolUI,
} from "@assistant-ui/react";
import { Code2, ExternalLink } from "lucide-react";

import { Button } from "@/components/ui/button";
import * as ws from "@/lib/workspace";
import { llmOpenInPanel, userOpenInPanel } from "@/workspace/host";
import { safeJson } from "@/workspace/sandbox";

type Args = {
  html: string;
  path?: string;
  data_paths?: string[];
};
type Result = {
  path: string;
  bytes: number;
  skipped: string[];
  opened_in_panel: boolean;
};

// Per-file cap on injected data, so a 200MB file referenced by data_paths
// can't lock the renderer.
const MAX_FILE_BYTES = 2 * 1024 * 1024;

const PARAMETERS = {
  type: "object",
  properties: {
    html: {
      type: "string",
      description:
        "HTML fragment (preferred) or full document. Saved as a workspace file and rendered in the side panel inside a sandboxed iframe with no network and no access to the host app. " +
        "Fragments automatically get the app's report stylesheet — write semantic HTML and use its classes instead of restyling from scratch: " +
        "h1 + <p class=\"subtitle\"> for the header; h2 for sections; plain <table> (already styled; add class=\"num\" to numeric cells/headers for right-alignment); " +
        "<div class=\"kpi-grid\"> of <div class=\"kpi\"><div class=\"value\">…</div><div class=\"label\">…</div></div> for headline metrics; " +
        ".card, .grid-2, .badge, .muted, .good/.bad/.warn for layout and emphasis. Dark mode is handled. " +
        "You can still include <style>/<script> for charts etc. To use workspace files, list them in `data_paths` and read them at runtime from `window.data[path]` (a string of the file's UTF-8 contents).",
    },
    path: {
      type: "string",
      description:
        "Workspace path to save the artifact at, e.g. 'report.html'. Defaults to an auto-numbered name under /artifacts/. Reusing a path overwrites it (iterate on the same artifact).",
    },
    data_paths: {
      type: "array",
      items: { type: "string" },
      description:
        "Workspace paths whose text contents are embedded into the artifact as `window.data[path]`. Use this to feed CSV / JSON / text into your visualization without inlining it in the html string.",
    },
  },
  required: ["html"],
  additionalProperties: false,
} as const;

function nextArtifactPath(): string {
  for (let i = 1; ; i++) {
    const p = `/artifacts/page-${i}.html`;
    if (!ws.exists(p)) return p;
  }
}

export const ShowHtmlTool = makeAssistantTool<Args, Result>({
  type: "frontend",
  toolName: "show_html",
  description:
    "Save model-authored HTML (with optional <script>) as a durable workspace artifact and display it in the side panel's sandboxed viewer. " +
    "Use this for custom visualizations, dashboards, or layouts that show_table / show_chat can't express. " +
    "The iframe has `sandbox=\"allow-scripts\"` with no same-origin and no network access — bundle any libraries inline, and read workspace files via `window.data` (populated from `data_paths`, embedded at save time). " +
    "Avoid using this for plain data tables — prefer show_table for those.",
  parameters: PARAMETERS as never,
  execute: async ({ html, path, data_paths }) => {
    const data: Record<string, string> = {};
    const skipped: string[] = [];
    for (const raw of data_paths ?? []) {
      const p = ws.normalizePath(raw);
      const bytes = ws.getBytes(p);
      if (!bytes) {
        skipped.push(`${p} (not found)`);
        continue;
      }
      if (bytes.byteLength > MAX_FILE_BYTES) {
        skipped.push(`${p} (>${MAX_FILE_BYTES} bytes)`);
        continue;
      }
      data[p] = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
    }

    // Embed the data so the artifact file is self-contained: it renders the
    // same from the panel, from history, or after export.
    const body = Object.keys(data).length
      ? `<script>window.data = ${safeJson(data)};</script>\n${html}`
      : html;
    const target = path ? path : nextArtifactPath();
    const written = ws.writeFile(target, body);
    const opened = llmOpenInPanel(written.path, { viewerId: "html" });
    return {
      path: written.path,
      bytes: written.size,
      skipped,
      opened_in_panel: opened,
    };
  },
});

export const ShowHtmlToolUI = makeAssistantToolUI<Args, Result>({
  toolName: "show_html",
  render: ({ result, isError, status }) => {
    const running = status.type === "running";
    return (
      <div className="my-2 rounded-lg border bg-card text-card-foreground">
        <div className="flex items-center gap-2 px-3 py-2 text-xs">
          <Code2 className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate font-mono">
            {result?.path ?? "artifact"}
          </span>
          {running && (
            <span className="ml-auto shrink-0 text-[10px] uppercase tracking-wide text-amber-500">
              rendering
            </span>
          )}
          {!running && !isError && result && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="ml-auto h-6 shrink-0 gap-1 px-2 text-[11px]"
              onClick={() => userOpenInPanel(result.path, { viewerId: "html" })}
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
        {!isError && result && result.skipped.length > 0 && (
          <div className="border-t px-3 py-1.5 text-[11px] text-muted-foreground">
            skipped: {result.skipped.join(", ")}
          </div>
        )}
      </div>
    );
  },
});
