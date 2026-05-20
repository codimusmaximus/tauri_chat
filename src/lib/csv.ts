export type ParsedCsv = {
  header: string[];
  rows: string[][];
  truncated: boolean;
};

// RFC 4180-ish parser: handles double-quoted fields with "" escapes and
// LF / CRLF line endings. Not built for streaming — fine for the table /
// chat-bubble preview use case where we only render the first N rows.
export function parseCsv(text: string, maxRows = 1000): ParsedCsv {
  const rows: string[][] = [];
  let field = "";
  let row: string[] = [];
  let inQuotes = false;
  let i = 0;
  const n = text.length;

  while (i < n) {
    const ch = text[i];

    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i++;
        continue;
      }
      field += ch;
      i++;
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
      i++;
      continue;
    }
    if (ch === ",") {
      row.push(field);
      field = "";
      i++;
      continue;
    }
    if (ch === "\n" || ch === "\r") {
      row.push(field);
      field = "";
      rows.push(row);
      row = [];
      if (ch === "\r" && text[i + 1] === "\n") i += 2;
      else i++;
      if (rows.length > maxRows) break;
      continue;
    }
    field += ch;
    i++;
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  const trimmed = rows.filter(
    (r) => !(r.length === 1 && r[0] === ""),
  );
  const header = trimmed.shift() ?? [];
  const truncated = trimmed.length > maxRows;
  return {
    header,
    rows: trimmed.slice(0, maxRows),
    truncated,
  };
}
