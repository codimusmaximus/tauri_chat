// Markdown notes viewer — Obsidian-style. Renders .md with GFM, resolves
// [[wikilinks]] to other workspace notes (click to navigate), and lists
// backlinks (notes that reference this one) at the bottom. The knowledge
// network is the link graph between .md files.

import { useEffect, useMemo, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { FileTextIcon, Link2Icon } from "lucide-react";

import { cn } from "@/lib/utils";
import type { ExtensionHost, FileMeta, ViewerPlugin, ViewerProps } from "@/workspace/types";

import { linksTo, noteName, preprocessWikilinks, resolveNote } from "@/lib/wikilinks";

function MarkdownViewer({ path, host }: ViewerProps) {
  const [tick, setTick] = useState(0);
  useEffect(() => host.files.subscribe(() => setTick((t) => t + 1)), [host]);

  const exists = host.files.exists(path);
  const raw = useMemo(
    () => (exists ? host.files.readText(path) : ""),
    [host, path, exists, tick],
  );
  const processed = useMemo(() => preprocessWikilinks(raw), [raw]);
  const mdPaths = useMemo(
    () =>
      host.files
        .list()
        .map((f) => f.path)
        .filter((p) => p.toLowerCase().endsWith(".md")),
    [host, tick],
  );

  const backlinks = useMemo(() => {
    const me = noteName(path);
    return mdPaths.filter((p) => {
      if (p === path) return false;
      try {
        return linksTo(host.files.readText(p), me);
      } catch {
        return false;
      }
    });
  }, [host, path, mdPaths]);

  if (!exists) {
    return (
      <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
        <span>
          <code>{path}</code> is not in the workspace.
        </span>
      </div>
    );
  }

  return (
    <div className="h-full overflow-auto">
      <div className="mx-auto max-w-3xl px-6 py-5">
        <ReactMarkdown
          remarkPlugins={[remarkGfm]}
          components={{
            h1: (p) => <h1 className="mb-3 mt-1 text-xl font-bold" {...p} />,
            h2: (p) => (
              <h2 className="mb-2 mt-5 border-b pb-1 text-base font-semibold" {...p} />
            ),
            h3: (p) => <h3 className="mb-1.5 mt-4 text-sm font-semibold" {...p} />,
            p: (p) => <p className="my-2 text-sm leading-relaxed" {...p} />,
            ul: (p) => <ul className="my-2 list-disc pl-5 text-sm" {...p} />,
            ol: (p) => <ol className="my-2 list-decimal pl-5 text-sm" {...p} />,
            li: (p) => <li className="my-0.5" {...p} />,
            blockquote: (p) => (
              <blockquote
                className="my-2 border-l-2 border-muted-foreground/30 pl-3 text-sm italic text-muted-foreground"
                {...p}
              />
            ),
            code: (p) => (
              <code
                className="rounded border bg-muted/50 px-1 py-0.5 font-mono text-xs"
                {...p}
              />
            ),
            pre: (p) => (
              <pre
                className="my-2 overflow-x-auto rounded-md border bg-muted/30 p-3 text-xs [&>code]:border-0 [&>code]:bg-transparent [&>code]:p-0"
                {...p}
              />
            ),
            table: (p) => (
              <table className="my-2 w-full border-collapse text-sm" {...p} />
            ),
            th: (p) => (
              <th className="border-b-2 px-2 py-1 text-left font-semibold" {...p} />
            ),
            td: (p) => <td className="border-b px-2 py-1" {...p} />,
            a: ({ href, children }) => (
              <NoteLink href={href} host={host} mdPaths={mdPaths}>
                {children}
              </NoteLink>
            ),
          }}
        >
          {processed}
        </ReactMarkdown>

        {backlinks.length > 0 && (
          <div className="mt-8 border-t pt-3">
            <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
              <Link2Icon className="size-3" />
              Linked from
            </div>
            <div className="flex flex-wrap gap-1.5">
              {backlinks.map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => host.panel.open(p)}
                  className="inline-flex items-center gap-1 rounded-md border bg-card px-2 py-0.5 text-xs hover:bg-muted"
                >
                  <FileTextIcon className="size-3 text-muted-foreground" />
                  {noteName(p)}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function NoteLink({
  href,
  host,
  mdPaths,
  children,
}: {
  href?: string;
  host: ExtensionHost;
  mdPaths: string[];
  children: React.ReactNode;
}) {
  if (href?.startsWith("wikilink:")) {
    const name = decodeURIComponent(href.slice("wikilink:".length));
    const target = resolveNote(name, mdPaths);
    return (
      <button
        type="button"
        disabled={!target}
        onClick={() => target && host.panel.open(target)}
        title={target ?? `No note named "${name}" yet`}
        className={cn(
          "inline rounded-sm px-0.5 text-sm",
          target
            ? "text-primary underline decoration-primary/40 underline-offset-2 hover:bg-primary/10"
            : "cursor-default text-muted-foreground underline decoration-dashed underline-offset-2",
        )}
      >
        {children}
      </button>
    );
  }
  if (href?.startsWith("workspace:")) {
    const path = decodeURIComponent(href.slice("workspace:".length).replace(/^\/+/, "/"));
    return (
      <button
        type="button"
        onClick={() => host.panel.open(path)}
        className="inline rounded-sm px-0.5 text-sm text-primary underline underline-offset-2 hover:bg-primary/10"
      >
        {children}
      </button>
    );
  }
  // External links: keep them visible but inert (no browser inside the app).
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="text-primary underline underline-offset-2"
    >
      {children}
    </a>
  );
}

export const markdownViewer: ViewerPlugin = {
  id: "markdown",
  displayName: "Note",
  match: (file: FileMeta) => (file.mimeType === "text/markdown" ? 100 : null),
  component: MarkdownViewer,
  modelHint:
    "rendered markdown note with clickable [[wikilinks]] and computed backlinks ('Linked from').",
};

export const markdownExtension = {
  id: "markdown",
  viewers: [markdownViewer],
};
