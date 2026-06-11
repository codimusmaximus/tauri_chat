// Excel viewer: .xlsx/.xls with sheet tabs, rendered through the same
// virtualized Grid as CSVs. SheetJS is lazy-loaded on first open so it never
// touches the main bundle.

import { useEffect, useState } from "react";

import type { FileMeta, ViewerPlugin, ViewerProps } from "@/workspace/types";

import { Grid } from "./index";

const EXCEL_MIMES = new Set([
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.ms-excel",
]);

type Workbook = {
  sheets: string[];
  /** sheet name → rows (first row = header). */
  data: Map<string, string[][]>;
};

function ExcelViewer({ path, host }: ViewerProps) {
  const [tick, setTick] = useState(0);
  useEffect(() => host.files.subscribe(() => setTick((t) => t + 1)), [host]);

  const [wb, setWb] = useState<Workbook | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [active, setActive] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setWb(null);
    setError(null);
    (async () => {
      if (!host.files.exists(path)) {
        setError("file is not in the workspace");
        return;
      }
      const bytes = host.files.read(path);
      const XLSX = await import("xlsx");
      const book = XLSX.read(bytes, { type: "array" });
      const data = new Map<string, string[][]>();
      for (const name of book.SheetNames) {
        const sheet = book.Sheets[name];
        if (!sheet) continue;
        const rows = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
          header: 1,
          raw: false,
          defval: "",
        });
        data.set(
          name,
          rows.map((r) => r.map((c) => String(c ?? ""))),
        );
      }
      if (cancelled) return;
      setWb({ sheets: book.SheetNames, data });
      setActive((prev) => (prev && book.SheetNames.includes(prev) ? prev : book.SheetNames[0] ?? null));
    })().catch((err) => {
      if (!cancelled) setError(err instanceof Error ? err.message : String(err));
    });
    return () => {
      cancelled = true;
    };
  }, [host, path, tick]);

  if (error) {
    return (
      <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
        <span>Cannot read workbook: {error}</span>
      </div>
    );
  }
  if (!wb || !active) {
    return (
      <div className="flex h-full items-center justify-center text-xs text-muted-foreground">
        <span className="animate-pulse">reading workbook…</span>
      </div>
    );
  }

  const rows = wb.data.get(active) ?? [];
  const header = rows[0] ?? [];
  const body = rows.slice(1);

  return (
    <div className="flex h-full flex-col">
      {wb.sheets.length > 1 && (
        <div className="flex shrink-0 gap-1 overflow-x-auto border-b bg-muted/30 px-2 pt-1.5">
          {wb.sheets.map((name) => (
            <button
              key={name}
              type="button"
              onClick={() => setActive(name)}
              className={
                name === active
                  ? "rounded-t-md border border-b-0 bg-background px-3 py-1 text-xs font-medium"
                  : "rounded-t-md px-3 py-1 text-xs text-muted-foreground hover:bg-muted/60"
              }
            >
              {name}
            </button>
          ))}
        </div>
      )}
      <div className="min-h-0 flex-1">
        {header.length === 0 ? (
          <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
            Sheet is empty.
          </div>
        ) : (
          <Grid key={`${path}:${active}`} header={header} rows={body} truncated={false} />
        )}
      </div>
    </div>
  );
}

export const excelViewer: ViewerPlugin = {
  id: "excel",
  displayName: "Workbook",
  match: (file: FileMeta) => (EXCEL_MIMES.has(file.mimeType) ? 100 : null),
  component: ExcelViewer,
};
