// HTML viewer: renders any workspace .html file through the host's hardened
// sandbox (allow-scripts only, null origin, no network). Artifacts written
// by show_html land here as durable files.

import { useEffect, useState } from "react";

import type { FileMeta, ViewerPlugin, ViewerProps } from "@/workspace/types";

function HtmlViewer({ path, host }: ViewerProps) {
  const [tick, setTick] = useState(0);
  useEffect(() => host.files.subscribe(() => setTick((t) => t + 1)), [host]);

  if (!host.files.exists(path)) {
    return (
      <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
        <span>
          <code>{path}</code> is not in the workspace.
        </span>
      </div>
    );
  }
  const html = host.files.readText(path);
  return (
    <div key={tick} className="h-full">
      {host.sandbox.renderHtml(html, { title: path })}
    </div>
  );
}

export const htmlViewer: ViewerPlugin = {
  id: "html",
  displayName: "HTML",
  match: (file: FileMeta) => (file.mimeType === "text/html" ? 100 : null),
  component: HtmlViewer,
};

export const htmlExtension = {
  id: "html",
  viewers: [htmlViewer],
};
