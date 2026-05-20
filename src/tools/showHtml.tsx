import { useMemo } from "react";
import {
  makeAssistantTool,
  makeAssistantToolUI,
} from "@assistant-ui/react";
import { Code2 } from "lucide-react";

import * as ws from "@/lib/workspace";

type Args = {
  html: string;
  data_paths?: string[];
  height?: number;
};
type Result = {
  html: string;
  data: Record<string, string>;
  height: number;
  skipped: string[];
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
        "Self-contained HTML fragment (body content). Renders inside a sandboxed iframe with no network and no access to the host app. " +
        "You can include <style> and <script> tags. To use workspace files, list them in `data_paths` and read them at runtime from `window.data[path]` (a string of the file's UTF-8 contents).",
    },
    data_paths: {
      type: "array",
      items: { type: "string" },
      description:
        "Workspace paths whose text contents will be made available in the iframe as `window.data[path]`. Use this to feed CSV / JSON / text into your visualization without inlining it in the html string.",
    },
    height: {
      type: "integer",
      description: "Iframe height in pixels. Defaults to 480.",
    },
  },
  required: ["html"],
  additionalProperties: false,
} as const;

export const ShowHtmlTool = makeAssistantTool<Args, Result>({
  type: "frontend",
  toolName: "show_html",
  description:
    "Render model-authored HTML (with optional <script>) in a sandboxed iframe inside the chat. " +
    "Use this for custom visualizations or layouts that show_table / show_chat can't express. " +
    "The iframe has `sandbox=\"allow-scripts\"` with no same-origin and no network access — bundle any libraries inline, and read workspace files via `window.data` (populated from `data_paths`). " +
    "Avoid using this for plain data tables — prefer show_table for those.",
  parameters: PARAMETERS as never,
  execute: async ({ html, data_paths, height }) => {
    const data: Record<string, string> = {};
    const skipped: string[] = [];
    for (const raw of data_paths ?? []) {
      const path = ws.normalizePath(raw);
      const bytes = ws.getBytes(path);
      if (!bytes) {
        skipped.push(`${path} (not found)`);
        continue;
      }
      if (bytes.byteLength > MAX_FILE_BYTES) {
        skipped.push(`${path} (>${MAX_FILE_BYTES} bytes)`);
        continue;
      }
      data[path] = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
    }
    return {
      html,
      data,
      height: typeof height === "number" && height > 0 ? height : 480,
      skipped,
    };
  },
});

export const ShowHtmlToolUI = makeAssistantToolUI<Args, Result>({
  toolName: "show_html",
  render: ({ result, isError, status }) => {
    const running = status.type === "running";
    return (
      <div className="my-2 rounded-lg border bg-card text-card-foreground">
        <div className="flex items-center gap-2 border-b px-3 py-2 text-xs font-medium">
          <Code2 className="size-3.5 text-muted-foreground" />
          <span>show_html</span>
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
        {!isError && result && <HtmlFrame result={result} />}
      </div>
    );
  },
});

function HtmlFrame({ result }: { result: Result }) {
  const srcDoc = useMemo(() => buildSrcDoc(result), [result]);
  return (
    <div className="flex flex-col">
      <iframe
        // `allow-scripts` runs the model's <script>. Crucially, we do NOT add
        // `allow-same-origin`, so the iframe gets a null origin and cannot
        // touch our localStorage, indexeddb, or cookies. There's also no
        // `allow-top-navigation`, `allow-popups`, or `allow-forms`, so
        // generated HTML can't navigate the host or exfiltrate data through
        // form submissions either.
        sandbox="allow-scripts"
        srcDoc={srcDoc}
        title="show_html"
        style={{ height: result.height }}
        className="w-full border-0"
      />
      {result.skipped.length > 0 && (
        <div className="border-t px-3 py-1.5 text-[11px] text-muted-foreground">
          skipped: {result.skipped.join(", ")}
        </div>
      )}
    </div>
  );
}

// JSON.stringify is safe for character content, but the literal sequence
// `</script>` inside a script body terminates the tag early in HTML parsers
// regardless of JSON quoting. Escaping the slash defuses it without
// changing the parsed value.
function safeJson(value: unknown): string {
  return JSON.stringify(value).replace(/<\//g, "<\\/");
}

function buildSrcDoc(result: Result): string {
  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8" />
<style>
  html, body { margin: 0; padding: 8px; font-family: system-ui, sans-serif; color: #111; background: #fff; }
  @media (prefers-color-scheme: dark) {
    html, body { color: #eee; background: #0a0a0a; }
  }
</style>
<script>window.data = ${safeJson(result.data)};</script>
</head>
<body>
${result.html}
</body>
</html>`;
}
