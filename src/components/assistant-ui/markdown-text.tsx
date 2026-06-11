"use client";

import "@assistant-ui/react-markdown/styles/dot.css";

import {
  type CodeHeaderProps,
  MarkdownTextPrimitive,
  unstable_memoizeMarkdownComponents as memoizeMarkdownComponents,
  useIsMarkdownCodeBlock,
} from "@assistant-ui/react-markdown";
import { useAuiState } from "@assistant-ui/react";
import remarkGfm from "remark-gfm";
import { type FC, memo, useEffect, useMemo, useState } from "react";
import { CheckIcon, CopyIcon, Download, PanelRight } from "lucide-react";

import { TooltipIconButton } from "@/components/assistant-ui/tooltip-icon-button";
import { CsvTable } from "@/components/csv-table";
import { parseCsv } from "@/lib/csv";
import * as ws from "@/lib/workspace";
import { userOpenInPanel } from "@/workspace/host";
import { cn } from "@/lib/utils";

const MarkdownTextImpl = () => {
  return (
    <MarkdownTextPrimitive
      remarkPlugins={[remarkGfm]}
      className="aui-md"
      // Permit our custom `attachment://figure/<toolCallId>/<index>` URLs
      // (react-markdown's default URL transform strips unknown schemes).
      urlTransform={passThroughUrl}
      components={defaultComponents}
    />
  );
};

export const MarkdownText = memo(MarkdownTextImpl);

function passThroughUrl(value: string): string {
  return value;
}

// Accepts both the short global-index form (preferred) and the legacy
// per-toolCallId form. Claude tends to hallucinate the long opaque ids,
// so the global form is what the system prompt teaches.
const FIGURE_REF_SHORT = /^attachment:\/\/figure\/(\d+)\/?$/;
const FIGURE_REF_LONG = /^attachment:\/\/figure\/([^/?#]+)\/(\d+)\/?$/;
const FIGURE_REF = /^attachment:\/\/figure\//;

function collectFigures(
  messages: ReadonlyArray<{ role: string; content: ReadonlyArray<unknown> }>,
): Array<{ toolCallId: string; index: number; b64: string }> {
  const out: Array<{ toolCallId: string; index: number; b64: string }> = [];
  for (const m of messages) {
    if (m.role !== "assistant") continue;
    for (const partUnknown of m.content) {
      const part = partUnknown as {
        type?: string;
        toolCallId?: string;
        result?: { figures?: string[] } | unknown;
      };
      if (part.type !== "tool-call") continue;
      const result = part.result as { figures?: string[] } | undefined;
      const figures = result?.figures;
      if (!Array.isArray(figures)) continue;
      figures.forEach((b64, i) => {
        if (typeof b64 === "string") {
          out.push({
            toolCallId: part.toolCallId ?? "",
            index: i,
            b64,
          });
        }
      });
    }
  }
  return out;
}

function useFigureDataUrl(src: string): {
  dataUrl?: string;
  reason?: string;
} {
  const messages = useAuiState((s) => s.thread.messages) ?? [];
  const figures = collectFigures(messages);

  // Preferred: ![alt](attachment://figure/N) where N is the global index.
  const shortMatch = src.match(FIGURE_REF_SHORT);
  if (shortMatch) {
    const n = Number(shortMatch[1]);
    const entry = figures[n];
    if (entry) return { dataUrl: `data:image/png;base64,${entry.b64}` };
    return { reason: `index ${n} out of ${figures.length} figures` };
  }

  // Legacy: ![alt](attachment://figure/<toolCallId>/<index>) with exact id.
  const longMatch = src.match(FIGURE_REF_LONG);
  if (longMatch) {
    const [, toolCallId, idxStr] = longMatch;
    const index = Number(idxStr);
    const exact = figures.find(
      (f) => f.toolCallId === toolCallId && f.index === index,
    );
    if (exact) return { dataUrl: `data:image/png;base64,${exact.b64}` };
    // Fallback: ignore the (likely hallucinated) toolCallId, use the index
    // as a 1-based pick among figures from that position.
    const fallback = figures[index];
    if (fallback) {
      return {
        dataUrl: `data:image/png;base64,${fallback.b64}`,
      };
    }
    return {
      reason: `tool ${toolCallId} #${index} not found; have ${figures.length}`,
    };
  }

  return { reason: "unrecognised reference format" };
}

function FigureRef({ src, alt }: { src: string; alt: string }) {
  const { dataUrl, reason } = useFigureDataUrl(src);

  if (!dataUrl) {
    if (reason) console.warn("[figureRef] missing", { src, reason });
    return <MissingFigure label={reason ? `${src} (${reason})` : src} />;
  }
  return (
    <img
      src={dataUrl}
      alt={alt}
      className="my-3 h-auto max-h-[600px] max-w-full rounded-md border border-border"
    />
  );
}

function MissingFigure({ label }: { label: string }) {
  return (
    <span className="inline-block rounded-md border border-dashed border-muted-foreground/40 px-2 py-1 text-xs text-muted-foreground">
      missing figure: {label}
    </span>
  );
}

// --- Workspace file references --------------------------------------------
//
//   ![chart](attachment://file/plot.png)         → inline image
//   [Download sales.csv](attachment://file/sales.csv)  → download link
//

const FILE_REF = /^attachment:\/\/file\/(.+)$/;
const TABLE_REF = /^attachment:\/\/table\/(.+)$/;

function parseFileRef(src: string): string | undefined {
  const m = src.match(FILE_REF);
  if (!m) return undefined;
  try {
    // Drop any query/fragment; decode in case the model URL-encoded the path.
    const raw = m[1]!.split("#")[0]!.split("?")[0]!;
    return decodeURIComponent(raw);
  } catch {
    return m[1];
  }
}

type TableRef = { path: string; maxRows: number };

function parseTableRef(src: string): TableRef | undefined {
  const m = src.match(TABLE_REF);
  if (!m) return undefined;
  const [rawPath, rawQuery] = m[1]!.split("#")[0]!.split("?");
  let path: string;
  try {
    path = decodeURIComponent(rawPath ?? "");
  } catch {
    path = rawPath ?? "";
  }
  // Allow `attachment://table/sales.csv?max_rows=50` so the model can cap
  // rendering without us inventing a new URL scheme per option.
  let maxRows = 200;
  if (rawQuery) {
    const params = new URLSearchParams(rawQuery);
    const v = Number(params.get("max_rows"));
    if (Number.isFinite(v) && v > 0) maxRows = v;
  }
  return { path, maxRows };
}

function useWorkspaceFileUrl(path: string | undefined): string | undefined {
  // Recompute when the workspace mutates so newly-created files become
  // available without needing the message to re-render for other reasons.
  const [tick, setTick] = useState(0);
  useEffect(() => ws.subscribe(() => setTick((t) => t + 1)), []);
  void tick;

  const url = useMemo(() => {
    if (!path) return undefined;
    const bytes = ws.getBytes(path);
    if (!bytes) return undefined;
    const blob = new Blob([bytes], { type: ws.inferMime(path) });
    return URL.createObjectURL(blob);
  }, [path, tick]);

  useEffect(
    () => () => {
      if (url) URL.revokeObjectURL(url);
    },
    [url],
  );

  return url;
}

function WorkspaceFileImage({ src, alt }: { src: string; alt: string }) {
  const path = parseFileRef(src);
  const url = useWorkspaceFileUrl(path);
  if (!path) {
    return <MissingFile label={src} />;
  }
  if (!url) {
    return <MissingFile label={path} />;
  }
  return (
    <img
      src={url}
      alt={alt}
      className="my-3 h-auto max-h-[600px] max-w-full rounded-md border border-border"
    />
  );
}

function WorkspaceFileLink({
  src,
  children,
}: {
  src: string;
  children: React.ReactNode;
}) {
  // Note: we deliberately don't pre-render an <a download> with a blob URL.
  // Tauri's webview intercepts blob navigations and the file never saves;
  // building the anchor on click works reliably. Subscribing keeps us in
  // sync with workspace changes so the button stays accurate.
  const [tick, setTick] = useState(0);
  useEffect(() => ws.subscribe(() => setTick((t) => t + 1)), []);
  void tick;

  const path = parseFileRef(src);
  const exists = !!(path && ws.exists(path));
  const name = path?.split("/").pop() ?? "download";

  if (!path || !exists) {
    return <MissingFile label={path ?? src} inline />;
  }

  const onClick = async (e: React.MouseEvent) => {
    e.preventDefault();
    try {
      await ws.saveFileAs(path);
    } catch (err) {
      console.error("[workspace-link] save failed", err);
    }
  };

  return (
    <button
      type="button"
      onClick={onClick}
      className="inline-flex items-center gap-1 rounded-md border border-border bg-card px-2 py-0.5 align-baseline text-sm font-medium text-foreground hover:bg-muted"
    >
      <Download className="size-3.5" />
      <span>{children}</span>
      <span className="text-xs text-muted-foreground">({name})</span>
    </button>
  );
}

function WorkspaceTable({ src }: { src: string }) {
  // Re-render when the workspace mutates so a CSV created later in the
  // conversation becomes visible without scrolling away and back.
  const [tick, setTick] = useState(0);
  useEffect(() => ws.subscribe(() => setTick((t) => t + 1)), []);
  void tick;

  const ref = parseTableRef(src);
  const parsed = useMemo(() => {
    if (!ref) return undefined;
    if (!ws.exists(ref.path)) return undefined;
    try {
      const text = ws.readFile(ref.path);
      return parseCsv(text, ref.maxRows);
    } catch {
      return undefined;
    }
  }, [ref?.path, ref?.maxRows, tick]);

  if (!ref) return <MissingFile label={src} />;
  if (!parsed) return <MissingFile label={ref.path} />;
  return (
    <div className="my-3 overflow-hidden rounded-md border border-border">
      <CsvTable
        header={parsed.header}
        rows={parsed.rows}
        truncated={parsed.truncated}
      />
    </div>
  );
}

// `workspace:/path` (also workspace://path) — opens the file in the side
// panel. A click is a user action even when the model authored the link.
const WORKSPACE_REF = /^workspace:\/{0,2}(.+)$/;

function WorkspacePanelLink({
  src,
  children,
}: {
  src: string;
  children: React.ReactNode;
}) {
  const [tick, setTick] = useState(0);
  useEffect(() => ws.subscribe(() => setTick((t) => t + 1)), []);
  void tick;

  const m = src.match(WORKSPACE_REF);
  let path: string | undefined;
  try {
    path = m ? decodeURIComponent(m[1]!.split("#")[0]!.split("?")[0]!) : undefined;
  } catch {
    path = m?.[1];
  }
  const exists = !!(path && ws.exists(path));

  if (!path || !exists) {
    return <MissingFile label={path ?? src} inline />;
  }

  return (
    <button
      type="button"
      onClick={() => userOpenInPanel(path)}
      className="inline-flex items-center gap-1 rounded-md border border-border bg-card px-2 py-0.5 align-baseline text-sm font-medium text-foreground hover:bg-muted"
    >
      <PanelRight className="size-3.5" />
      <span>{children}</span>
    </button>
  );
}

function MissingFile({
  label,
  inline,
}: {
  label: string;
  inline?: boolean;
}) {
  return (
    <span
      className={cn(
        "rounded-md border border-dashed border-destructive/40 px-2 py-1 text-xs text-destructive",
        inline ? "inline-block" : "block",
      )}
    >
      missing file: {label}
    </span>
  );
}

const CodeHeader: FC<CodeHeaderProps> = ({ language, code }) => {
  const { isCopied, copyToClipboard } = useCopyToClipboard();
  const onCopy = () => {
    if (!code || isCopied) return;
    copyToClipboard(code);
  };

  return (
    <div className="aui-code-header-root mt-2.5 flex items-center justify-between rounded-t-lg border border-border/50 border-b-0 bg-muted/50 px-3 py-1.5 text-xs">
      <span className="aui-code-header-language font-medium text-muted-foreground lowercase">
        {language}
      </span>
      <TooltipIconButton tooltip="Copy" onClick={onCopy}>
        {!isCopied && <CopyIcon />}
        {isCopied && <CheckIcon />}
      </TooltipIconButton>
    </div>
  );
};

const useCopyToClipboard = ({
  copiedDuration = 3000,
}: {
  copiedDuration?: number;
} = {}) => {
  const [isCopied, setIsCopied] = useState<boolean>(false);

  const copyToClipboard = (value: string) => {
    if (!value || typeof navigator === "undefined" || !navigator.clipboard) {
      return;
    }

    navigator.clipboard.writeText(value).then(
      () => {
        setIsCopied(true);
        setTimeout(() => setIsCopied(false), copiedDuration);
      },
      () => {},
    );
  };

  return { isCopied, copyToClipboard };
};

const defaultComponents = memoizeMarkdownComponents({
  h1: ({ className, ...props }) => (
    <h1
      className={cn(
        "aui-md-h1 mb-2 scroll-m-20 font-semibold text-base first:mt-0 last:mb-0",
        className,
      )}
      {...props}
    />
  ),
  h2: ({ className, ...props }) => (
    <h2
      className={cn(
        "aui-md-h2 mt-3 mb-1.5 scroll-m-20 font-semibold text-sm first:mt-0 last:mb-0",
        className,
      )}
      {...props}
    />
  ),
  h3: ({ className, ...props }) => (
    <h3
      className={cn(
        "aui-md-h3 mt-2.5 mb-1 scroll-m-20 font-semibold text-sm first:mt-0 last:mb-0",
        className,
      )}
      {...props}
    />
  ),
  h4: ({ className, ...props }) => (
    <h4
      className={cn(
        "aui-md-h4 mt-2 mb-1 scroll-m-20 font-medium text-sm first:mt-0 last:mb-0",
        className,
      )}
      {...props}
    />
  ),
  h5: ({ className, ...props }) => (
    <h5
      className={cn(
        "aui-md-h5 mt-2 mb-1 font-medium text-sm first:mt-0 last:mb-0",
        className,
      )}
      {...props}
    />
  ),
  h6: ({ className, ...props }) => (
    <h6
      className={cn(
        "aui-md-h6 mt-2 mb-1 font-medium text-sm first:mt-0 last:mb-0",
        className,
      )}
      {...props}
    />
  ),
  p: ({ className, ...props }) => (
    <p
      className={cn(
        "aui-md-p my-2.5 leading-normal first:mt-0 last:mb-0",
        className,
      )}
      {...props}
    />
  ),
  a: function Anchor({ className, href, children, ...props }) {
    if (typeof href === "string" && FILE_REF.test(href)) {
      return <WorkspaceFileLink src={href}>{children}</WorkspaceFileLink>;
    }
    if (typeof href === "string" && WORKSPACE_REF.test(href)) {
      return <WorkspacePanelLink src={href}>{children}</WorkspacePanelLink>;
    }
    return (
      <a
        href={href}
        className={cn(
          "aui-md-a text-primary underline underline-offset-2 hover:text-primary/80",
          className,
        )}
        {...props}
      >
        {children}
      </a>
    );
  },
  blockquote: ({ className, ...props }) => (
    <blockquote
      className={cn(
        "aui-md-blockquote my-2.5 border-muted-foreground/30 border-s-2 ps-3 text-muted-foreground italic",
        className,
      )}
      {...props}
    />
  ),
  ul: ({ className, ...props }) => (
    <ul
      className={cn(
        "aui-md-ul my-2 ms-4 list-disc marker:text-muted-foreground [&>li]:mt-1",
        className,
      )}
      {...props}
    />
  ),
  ol: ({ className, ...props }) => (
    <ol
      className={cn(
        "aui-md-ol my-2 ms-4 list-decimal marker:text-muted-foreground [&>li]:mt-1",
        className,
      )}
      {...props}
    />
  ),
  hr: ({ className, ...props }) => (
    <hr
      className={cn("aui-md-hr my-2 border-muted-foreground/20", className)}
      {...props}
    />
  ),
  table: ({ className, ...props }) => (
    <div className="my-2 max-w-full overflow-x-auto">
      <table
        className={cn(
          "aui-md-table w-full border-separate border-spacing-0",
          className,
        )}
        {...props}
      />
    </div>
  ),
  th: ({ className, ...props }) => (
    <th
      className={cn(
        "aui-md-th bg-muted px-2 py-1 text-start font-medium first:rounded-ss-lg last:rounded-se-lg [[align=center]]:text-center [[align=right]]:text-right",
        className,
      )}
      {...props}
    />
  ),
  td: ({ className, ...props }) => (
    <td
      className={cn(
        "aui-md-td border-muted-foreground/20 border-s border-b px-2 py-1 text-start last:border-e [[align=center]]:text-center [[align=right]]:text-right",
        className,
      )}
      {...props}
    />
  ),
  tr: ({ className, ...props }) => (
    <tr
      className={cn(
        "aui-md-tr m-0 border-b p-0 first:border-t [&:last-child>td:first-child]:rounded-es-lg [&:last-child>td:last-child]:rounded-ee-lg",
        className,
      )}
      {...props}
    />
  ),
  li: ({ className, ...props }) => (
    <li className={cn("aui-md-li leading-normal", className)} {...props} />
  ),
  sup: ({ className, ...props }) => (
    <sup
      className={cn("aui-md-sup [&>a]:text-xs [&>a]:no-underline", className)}
      {...props}
    />
  ),
  pre: ({ className, ...props }) => (
    <pre
      className={cn(
        "aui-md-pre overflow-x-auto rounded-t-none rounded-b-lg border border-border/50 border-t-0 bg-muted/30 p-3 text-xs leading-relaxed",
        className,
      )}
      {...props}
    />
  ),
  code: function Code({ className, ...props }) {
    const isCodeBlock = useIsMarkdownCodeBlock();
    return (
      <code
        className={cn(
          !isCodeBlock &&
            "aui-md-inline-code rounded-md border border-border/50 bg-muted/50 px-1.5 py-0.5 font-mono text-[0.85em]",
          className,
        )}
        {...props}
      />
    );
  },
  img: function Img({ src, alt, className, ...props }) {
    if (typeof src === "string" && FIGURE_REF.test(src)) {
      return <FigureRef src={src} alt={alt ?? ""} />;
    }
    if (typeof src === "string" && TABLE_REF.test(src)) {
      return <WorkspaceTable src={src} />;
    }
    if (typeof src === "string" && FILE_REF.test(src)) {
      return <WorkspaceFileImage src={src} alt={alt ?? ""} />;
    }
    return (
      <img
        src={src}
        alt={alt}
        className={cn(
          "aui-md-img my-2 h-auto max-h-[600px] max-w-full rounded-md",
          className,
        )}
        {...props}
      />
    );
  },
  CodeHeader,
});
