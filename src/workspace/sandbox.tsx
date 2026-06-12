// The single hardened renderer for model-authored HTML. Anything that
// displays untrusted markup (the html viewer) must go through here — one
// implementation to audit.

import { useMemo } from "react";

import type { SandboxOptions } from "./types";

// JSON.stringify is safe for character content, but the literal sequence
// `</script>` inside a script body terminates the tag early in HTML parsers
// regardless of JSON quoting. Escaping the slash defuses it without
// changing the parsed value.
export function safeJson(value: unknown): string {
  return JSON.stringify(value).replace(/<\//g, "<\\/");
}

// The standard report template applied to HTML *fragments*: consistent
// typography, styled tables, and a small set of layout classes so every
// artifact looks like it belongs to the app. Documented for the model in
// the html viewer's modelHint (src/extensions/html) — keep the two in sync.
const TEMPLATE_CSS = `
  :root {
    --fg: #1a1a1a; --bg: #ffffff; --muted: #6b7280; --border: #e5e7eb;
    --card: #f8fafc; --accent: #2563eb; --good: #16a34a; --bad: #dc2626; --warn: #d97706;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --fg: #ededed; --bg: #0a0a0a; --muted: #9ca3af; --border: #27272a;
      --card: #141417; --accent: #60a5fa; --good: #4ade80; --bad: #f87171; --warn: #fbbf24;
    }
  }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; }
  body {
    font-family: system-ui, -apple-system, sans-serif; color: var(--fg);
    background: var(--bg); padding: 20px 24px; line-height: 1.55; font-size: 14px;
  }
  h1 { font-size: 20px; margin: 0 0 4px; }
  h2 { font-size: 15px; margin: 24px 0 8px; border-bottom: 1px solid var(--border); padding-bottom: 4px; }
  h3 { font-size: 13px; margin: 16px 0 6px; }
  p { margin: 6px 0; }
  .subtitle { color: var(--muted); margin: 0 0 16px; font-size: 13px; }
  .muted { color: var(--muted); }
  .good { color: var(--good); } .bad { color: var(--bad); } .warn { color: var(--warn); }
  table { border-collapse: collapse; width: 100%; margin: 8px 0; font-size: 13px; }
  th { text-align: left; font-weight: 600; border-bottom: 2px solid var(--border); padding: 5px 8px; }
  td { border-bottom: 1px solid var(--border); padding: 5px 8px; }
  tr:hover td { background: var(--card); }
  td.num, th.num { text-align: right; font-variant-numeric: tabular-nums; }
  .kpi-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap: 10px; margin: 12px 0; }
  .kpi { background: var(--card); border: 1px solid var(--border); border-radius: 8px; padding: 10px 12px; }
  .kpi .value { font-size: 20px; font-weight: 700; }
  .kpi .label { font-size: 11px; color: var(--muted); text-transform: uppercase; letter-spacing: .04em; }
  .grid-2 { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; }
  .card { background: var(--card); border: 1px solid var(--border); border-radius: 8px; padding: 12px 14px; margin: 8px 0; }
  .badge { display: inline-block; border: 1px solid var(--border); border-radius: 999px; padding: 1px 8px; font-size: 11px; color: var(--muted); }
  code { background: var(--card); border: 1px solid var(--border); border-radius: 4px; padding: 0 4px; font-size: 12px; }
  canvas, svg, img { max-width: 100%; }
`;

function buildSrcDoc(html: string, data?: Record<string, string>): string {
  const looksComplete = /^\s*(<!doctype|<html)/i.test(html);
  if (looksComplete && !data) return html;
  const dataScript = data ? `<script>window.data = ${safeJson(data)};</script>` : "";
  if (looksComplete) {
    // Full document but needs window.data injected before its own scripts.
    return html.replace(/<head([^>]*)>/i, `<head$1>${dataScript}`);
  }
  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8" />
<style>${TEMPLATE_CSS}</style>
${dataScript}
</head>
<body>
${html}
</body>
</html>`;
}

export function SandboxedHtml({
  html,
  data,
  title,
  height,
}: {
  html: string;
  /** Optional workspace file contents exposed as `window.data[path]`. */
  data?: Record<string, string>;
  title?: string;
  height?: string | number;
}) {
  const srcDoc = useMemo(() => buildSrcDoc(html, data), [html, data]);
  return (
    <iframe
      // `allow-scripts` runs the model's <script>. Crucially, we do NOT add
      // `allow-same-origin`, so the iframe gets a null origin and cannot
      // touch our localStorage, indexeddb, or cookies. There's also no
      // `allow-top-navigation`, `allow-popups`, or `allow-forms`, so
      // generated HTML can't navigate the host or exfiltrate data through
      // form submissions either.
      sandbox="allow-scripts"
      srcDoc={srcDoc}
      title={title ?? "sandboxed-html"}
      style={{ height: height ?? "100%" }}
      className="w-full border-0"
    />
  );
}

export function renderSandboxedHtml(html: string, opts?: SandboxOptions) {
  return (
    <SandboxedHtml
      html={html}
      title={opts?.title}
      height={opts?.height}
      data={opts?.data}
    />
  );
}
