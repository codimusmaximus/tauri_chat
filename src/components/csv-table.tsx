import { useMemo, useState } from "react";
import { ArrowDown, ArrowUp, ArrowUpDown, Search } from "lucide-react";

import { cn } from "@/lib/utils";

type SortDir = "asc" | "desc";
type SortState = { col: number; dir: SortDir } | null;

export function CsvTable({
  header,
  rows,
  truncated,
  totalLabel,
}: {
  header: string[];
  rows: string[][];
  truncated: boolean;
  totalLabel?: string;
}) {
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<SortState>(null);

  // Per-column numeric heuristic: if every non-empty value in a column
  // parses as a finite number, treat it as numeric for sort purposes.
  // Computed once per rows shape — cheap and stable for our row counts.
  const numericCol = useMemo(() => {
    return header.map((_, ci) => {
      let sawAny = false;
      for (const r of rows) {
        const v = r[ci];
        if (v === undefined || v === "") continue;
        sawAny = true;
        if (!Number.isFinite(Number(v))) return false;
      }
      return sawAny;
    });
  }, [header, rows]);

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

  const onHeaderClick = (i: number) => {
    setSort((prev) => {
      if (!prev || prev.col !== i) return { col: i, dir: "asc" };
      if (prev.dir === "asc") return { col: i, dir: "desc" };
      return null;
    });
  };

  const hiddenByFilter = rows.length - filtered.length;

  return (
    <div className="flex flex-col">
      <div className="flex items-center gap-2 border-b bg-muted/30 px-2 py-1.5">
        <Search className="size-3.5 text-muted-foreground" />
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Filter rows…"
          className="min-w-0 flex-1 bg-transparent text-xs outline-none placeholder:text-muted-foreground"
        />
        <span className="shrink-0 text-[10px] text-muted-foreground">
          {sorted.length} / {rows.length}
        </span>
      </div>
      <div className="max-h-[480px] overflow-auto">
        <table className="w-full border-collapse text-xs">
          <thead className="sticky top-0 bg-muted/60 backdrop-blur">
            <tr>
              {header.map((h, i) => {
                const active = sort?.col === i;
                return (
                  <th
                    key={i}
                    onClick={() => onHeaderClick(i)}
                    className="cursor-pointer select-none border-b px-2 py-1.5 text-left font-medium hover:bg-muted/80"
                  >
                    <span className="inline-flex items-center gap-1">
                      <span>{h}</span>
                      <SortIcon active={active} dir={sort?.dir} />
                    </span>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {sorted.map((row, ri) => (
              <tr key={ri} className="odd:bg-muted/20">
                {header.map((_, ci) => (
                  <td
                    key={ci}
                    className={cn(
                      "border-b border-border/40 px-2 py-1 align-top font-mono",
                      numericCol[ci] && "text-right tabular-nums",
                    )}
                  >
                    {row[ci] ?? ""}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {(truncated || hiddenByFilter > 0) && (
        <div className="border-t px-3 py-1.5 text-[11px] text-muted-foreground">
          {hiddenByFilter > 0 && (
            <span>filtered out {hiddenByFilter} row{hiddenByFilter === 1 ? "" : "s"}</span>
          )}
          {hiddenByFilter > 0 && truncated && <span> · </span>}
          {truncated && (
            <span>
              showing first {rows.length}
              {totalLabel ? ` ${totalLabel}` : " rows"} (truncated)
            </span>
          )}
        </div>
      )}
    </div>
  );
}

function SortIcon({ active, dir }: { active: boolean; dir?: SortDir }) {
  if (!active) {
    return <ArrowUpDown className="size-3 text-muted-foreground/40" />;
  }
  return dir === "asc" ? (
    <ArrowUp className="size-3 text-foreground" />
  ) : (
    <ArrowDown className="size-3 text-foreground" />
  );
}
