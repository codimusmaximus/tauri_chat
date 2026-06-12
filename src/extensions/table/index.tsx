// Table viewer: CSV/TSV with client-side sort, filter and windowed rendering
// so six-figure row counts stay smooth (no 200-row cap like the inline chat
// table). xlsx sheets and sqlite tables join in phase 2.

import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowUp, ArrowUpDown, Search } from "lucide-react";

// Pure utilities (no app state) — allowed extension imports alongside
// workspace/types; everything stateful comes through `host`.
import { parseCsv } from "@/lib/csv";
import { cn } from "@/lib/utils";
import type { FileMeta, ViewerPlugin, ViewerProps } from "@/workspace/types";

// Circular on purpose: excel.tsx pulls Grid from here. Safe because Grid is
// a hoisted function declaration and excelViewer is only referenced after
// both modules finish evaluating.
import { excelViewer } from "./excel";

const MAX_ROWS = 200_000;
const ROW_H = 26;
const OVERSCAN = 12;

type SortState = { col: number; dir: "asc" | "desc" } | null;

function TableViewer({ path, host }: ViewerProps) {
  const [tick, setTick] = useState(0);
  useEffect(() => host.files.subscribe(() => setTick((t) => t + 1)), [host]);

  const parsed = useMemo(() => {
    if (!host.files.exists(path)) return null;
    try {
      return parseCsv(host.files.readText(path), MAX_ROWS);
    } catch {
      return null;
    }
  }, [host, path, tick]);

  if (!parsed) {
    return (
      <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
        <span>
          Cannot read <code>{path}</code> as a table.
        </span>
      </div>
    );
  }
  return <Grid key={tick} header={parsed.header} rows={parsed.rows} truncated={parsed.truncated} />;
}

export function Grid({
  header,
  rows,
  truncated,
}: {
  header: string[];
  rows: string[][];
  truncated: boolean;
}) {
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<SortState>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportH, setViewportH] = useState(600);
  const bodyRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setViewportH(el.clientHeight));
    ro.observe(el);
    setViewportH(el.clientHeight);
    return () => ro.disconnect();
  }, []);

  const numericCol = useMemo(
    () =>
      header.map((_, ci) => {
        let sawAny = false;
        for (const r of rows) {
          const v = r[ci];
          if (v === undefined || v === "") continue;
          sawAny = true;
          if (!Number.isFinite(Number(v))) return false;
        }
        return sawAny;
      }),
    [header, rows],
  );

  const filtered = useMemo(() => {
    if (!query.trim()) return rows;
    const q = query.toLowerCase();
    return rows.filter((r) => r.some((cell) => cell?.toLowerCase().includes(q)));
  }, [rows, query]);

  const sorted = useMemo(() => {
    if (!sort) return filtered;
    const { col, dir } = sort;
    const sign = dir === "asc" ? 1 : -1;
    const isNum = numericCol[col];
    return [...filtered].sort((a, b) => {
      const av = a[col] ?? "";
      const bv = b[col] ?? "";
      if (isNum) {
        const an = av === "" ? Number.POSITIVE_INFINITY : Number(av);
        const bn = bv === "" ? Number.POSITIVE_INFINITY : Number(bv);
        return (an - bn) * sign;
      }
      return av.localeCompare(bv) * sign;
    });
  }, [filtered, sort, numericCol]);

  const onHeaderClick = (i: number) =>
    setSort((prev) => {
      if (!prev || prev.col !== i) return { col: i, dir: "asc" };
      if (prev.dir === "asc") return { col: i, dir: "desc" };
      return null;
    });

  // Windowing: only the visible slice (plus overscan) exists in the DOM.
  const first = Math.max(0, Math.floor(scrollTop / ROW_H) - OVERSCAN);
  const last = Math.min(sorted.length, Math.ceil((scrollTop + viewportH) / ROW_H) + OVERSCAN);
  const visible = sorted.slice(first, last);

  const gridTemplate = `repeat(${header.length}, minmax(110px, 1fr))`;
  const hiddenByFilter = rows.length - filtered.length;

  return (
    <div className="flex h-full flex-col text-xs">
      <div className="flex shrink-0 items-center gap-2 border-b bg-muted/30 px-2 py-1.5">
        <Search className="size-3.5 text-muted-foreground" />
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Filter rows…"
          className="min-w-0 flex-1 bg-transparent outline-none placeholder:text-muted-foreground"
        />
        <span className="shrink-0 tabular-nums text-[10px] text-muted-foreground">
          {sorted.length.toLocaleString()} / {rows.length.toLocaleString()} rows
        </span>
      </div>

      <div ref={bodyRef} className="min-h-0 flex-1 overflow-auto" onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}>
        <div className="min-w-max">
          <div
            className="sticky top-0 z-10 grid border-b bg-muted/80 backdrop-blur"
            style={{ gridTemplateColumns: gridTemplate }}
          >
            {header.map((h, i) => {
              const active = sort?.col === i;
              return (
                <button
                  key={i}
                  type="button"
                  onClick={() => onHeaderClick(i)}
                  className="flex items-center gap-1 truncate px-2 py-1.5 text-left font-medium hover:bg-muted"
                >
                  <span className="truncate">{h}</span>
                  {active ? (
                    sort!.dir === "asc" ? (
                      <ArrowUp className="size-3 shrink-0" />
                    ) : (
                      <ArrowDown className="size-3 shrink-0" />
                    )
                  ) : (
                    <ArrowUpDown className="size-3 shrink-0 text-muted-foreground/40" />
                  )}
                </button>
              );
            })}
          </div>

          <div className="relative" style={{ height: sorted.length * ROW_H }}>
            {visible.map((row, vi) => {
              const ri = first + vi;
              return (
                <div
                  key={ri}
                  className={cn("absolute left-0 right-0 grid items-center", ri % 2 === 1 && "bg-muted/20")}
                  style={{ top: ri * ROW_H, height: ROW_H, gridTemplateColumns: gridTemplate }}
                >
                  {header.map((_, ci) => (
                    <div
                      key={ci}
                      title={row[ci] ?? ""}
                      className={cn(
                        "truncate px-2 font-mono",
                        numericCol[ci] && "text-right tabular-nums",
                      )}
                    >
                      {row[ci] ?? ""}
                    </div>
                  ))}
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {(truncated || hiddenByFilter > 0) && (
        <div className="shrink-0 border-t px-3 py-1 text-[10px] text-muted-foreground">
          {hiddenByFilter > 0 && <span>filtered out {hiddenByFilter.toLocaleString()} rows</span>}
          {hiddenByFilter > 0 && truncated && <span> · </span>}
          {truncated && <span>showing first {MAX_ROWS.toLocaleString()} rows</span>}
        </div>
      )}
    </div>
  );
}

const TABLE_MIME = new Set(["text/csv", "text/tab-separated-values"]);

// Rows echoed back to the model when it opens a table — context, not
// presentation; the panel renders the full file.
const SAMPLE_ROWS = 20;

export const tableViewer: ViewerPlugin = {
  id: "table",
  displayName: "Table",
  match: (file: FileMeta) => (TABLE_MIME.has(file.mimeType) ? 100 : null),
  component: TableViewer,
  modelHint:
    "CSV/TSV as a sortable, filterable table — full row count, no truncation for the user. " +
    "THE way to show tabular data; never hand-build HTML tables. " +
    "Opening one echoes the header plus a small row sample back to you.",
  sample: (path, host) => {
    const all = parseCsv(host.files.readText(path), Number.MAX_SAFE_INTEGER);
    return {
      header: all.header,
      rows: all.rows.slice(0, SAMPLE_ROWS),
      total_rows: all.rows.length,
      truncated: all.rows.length > SAMPLE_ROWS,
    };
  },
};

export const tableExtension = {
  id: "table",
  viewers: [tableViewer, excelViewer],
};
