// Universal file viewer: text/code, pretty-printed JSON, images — and a hex
// dump with SHA-256 for anything binary, so no workspace file is ever a
// dead end (the forensics requirement).

import { useEffect, useMemo, useState } from "react";

import type { ExtensionHost, FileMeta, ViewerPlugin, ViewerProps } from "@/workspace/types";

const IMAGE_MIME = /^image\//;

type SubViewProps = { path: string; meta: FileMeta; host: ExtensionHost };

function FileViewer({ path, host }: ViewerProps) {
  // Re-read when the workspace mutates (run_python may rewrite the file).
  const [tick, setTick] = useState(0);
  useEffect(() => host.files.subscribe(() => setTick((t) => t + 1)), [host]);

  const meta = useMemo(
    () => host.files.list().find((f) => f.path === path),
    [host, path, tick],
  );

  if (!meta) {
    return <Missing path={path} />;
  }
  if (IMAGE_MIME.test(meta.mimeType)) {
    return <ImageView key={tick} path={path} meta={meta} host={host} />;
  }
  if (meta.isText) {
    return <TextView key={tick} path={path} meta={meta} host={host} />;
  }
  return <HexView key={tick} path={path} meta={meta} host={host} />;
}

function Missing({ path }: { path: string }) {
  return (
    <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
      <span>
        <code>{path}</code> is not in the workspace.
      </span>
    </div>
  );
}

function ImageView({ path, host }: SubViewProps) {
  const url = useMemo(() => {
    const bytes = host.files.read(path);
    return URL.createObjectURL(new Blob([bytes]));
  }, [host, path]);
  useEffect(() => () => URL.revokeObjectURL(url), [url]);
  return (
    <div className="flex h-full items-start justify-center overflow-auto p-4">
      <img src={url} alt={path} className="max-w-full rounded-md border" />
    </div>
  );
}

const MAX_TEXT_BYTES = 4 * 1024 * 1024;

function TextView({ path, meta, host }: SubViewProps) {
  const { text, pretty, truncated } = useMemo(() => {
    if (meta.size > MAX_TEXT_BYTES) {
      const head = host.files.read(path).slice(0, MAX_TEXT_BYTES);
      return {
        text: new TextDecoder("utf-8", { fatal: false }).decode(head),
        pretty: false,
        truncated: true,
      };
    }
    const raw = host.files.readText(path);
    if (meta.mimeType === "application/json") {
      try {
        return { text: JSON.stringify(JSON.parse(raw), null, 2), pretty: true, truncated: false };
      } catch {
        // fall through to raw
      }
    }
    return { text: raw, pretty: false, truncated: false };
  }, [host, path, meta.size, meta.mimeType]);

  const lines = useMemo(() => text.split("\n"), [text]);

  return (
    <div className="h-full overflow-auto">
      <table className="w-full border-collapse font-mono text-xs leading-5">
        <tbody>
          {lines.map((line, i) => (
            <tr key={i}>
              <td className="w-px select-none border-r bg-muted/30 px-2 text-right align-top tabular-nums text-muted-foreground/60">
                {i + 1}
              </td>
              <td className="whitespace-pre-wrap break-all px-2 align-top">{line}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {(truncated || pretty) && (
        <div className="sticky bottom-0 border-t bg-muted/60 px-3 py-1 text-[10px] text-muted-foreground backdrop-blur">
          {pretty && <span>pretty-printed JSON</span>}
          {pretty && truncated && <span> · </span>}
          {truncated && <span>showing first {MAX_TEXT_BYTES / 1024 / 1024} MB</span>}
        </div>
      )}
    </div>
  );
}

const HEX_BYTES_SHOWN = 64 * 1024;

function HexView({ path, meta, host }: SubViewProps) {
  const bytes = useMemo(() => host.files.read(path), [host, path]);
  const [sha, setSha] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    // Copy into a fresh ArrayBuffer — `bytes` may be a view into a larger one.
    crypto.subtle
      .digest("SHA-256", bytes.slice())
      .then((buf) => {
        if (cancelled) return;
        const hex = [...new Uint8Array(buf)]
          .map((b) => b.toString(16).padStart(2, "0"))
          .join("");
        setSha(hex);
      })
      .catch(() => setSha(null));
    return () => {
      cancelled = true;
    };
  }, [bytes]);

  const rows = useMemo(() => {
    const shown = bytes.subarray(0, HEX_BYTES_SHOWN);
    const out: { offset: string; hex: string; ascii: string }[] = [];
    for (let off = 0; off < shown.length; off += 16) {
      const chunk = shown.subarray(off, off + 16);
      const hex = [...chunk]
        .map((b, i) => b.toString(16).padStart(2, "0") + (i === 7 ? " " : ""))
        .join(" ");
      const ascii = [...chunk]
        .map((b) => (b >= 0x20 && b < 0x7f ? String.fromCharCode(b) : "."))
        .join("");
      out.push({ offset: off.toString(16).padStart(8, "0"), hex, ascii });
    }
    return out;
  }, [bytes]);

  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b bg-muted/30 px-3 py-1.5 font-mono text-[10px] text-muted-foreground">
        <span>{meta.size} bytes</span>
        <span className="break-all">sha256: {sha ?? "computing…"}</span>
      </div>
      <div className="min-h-0 flex-1 overflow-auto p-2 font-mono text-[11px] leading-5">
        {rows.map((r) => (
          <div key={r.offset} className="flex gap-3 whitespace-pre">
            <span className="text-muted-foreground/60">{r.offset}</span>
            <span>{r.hex}</span>
            <span className="text-muted-foreground">{r.ascii}</span>
          </div>
        ))}
        {bytes.length > HEX_BYTES_SHOWN && (
          <div className="px-1 py-2 text-[10px] text-muted-foreground">
            … {bytes.length - HEX_BYTES_SHOWN} more bytes (showing first 64 KB)
          </div>
        )}
      </div>
    </div>
  );
}

export const fileViewer: ViewerPlugin = {
  id: "file",
  displayName: "File",
  // Universal fallback — bids low on everything so format-specific viewers
  // win, but every file can always be opened somehow.
  match: (file: FileMeta) => {
    if (IMAGE_MIME.test(file.mimeType)) return 50;
    if (file.mimeType === "application/json") return 40;
    return 1;
  },
  component: FileViewer,
};

export const fileViewerExtension = {
  id: "file-viewer",
  viewers: [fileViewer],
};
