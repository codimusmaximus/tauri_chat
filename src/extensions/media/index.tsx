// Media viewers: image, video, audio, PDF. Each renders from a blob URL of
// the workspace bytes; nothing leaves the app. Whether a given video/audio
// codec plays depends on the system WebKitGTK — when it can't, the user
// still has the panel's Save-as, and the hint bar says so.

import { useEffect, useMemo, useState } from "react";

import type { ExtensionHost, FileMeta, ViewerPlugin, ViewerProps } from "@/workspace/types";

function useBlobUrl(host: ExtensionHost, path: string, mime: string): string | null {
  const [tick, setTick] = useState(0);
  useEffect(() => host.files.subscribe(() => setTick((t) => t + 1)), [host]);
  const url = useMemo(() => {
    if (!host.files.exists(path)) return null;
    const bytes = host.files.read(path);
    return URL.createObjectURL(new Blob([bytes], { type: mime }));
  }, [host, path, mime, tick]);
  useEffect(
    () => () => {
      if (url) URL.revokeObjectURL(url);
    },
    [url],
  );
  return url;
}

function meta(host: ExtensionHost, path: string): FileMeta | undefined {
  return host.files.list().find((f) => f.path === path);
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

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function InfoBar({ children }: { children: React.ReactNode }) {
  return (
    <div className="shrink-0 border-t bg-muted/30 px-3 py-1.5 text-[10px] text-muted-foreground">
      {children}
    </div>
  );
}

// --- Image ------------------------------------------------------------------

function ImageView({ path, host }: ViewerProps) {
  const m = meta(host, path);
  const url = useBlobUrl(host, path, m?.mimeType ?? "image/png");
  const [dims, setDims] = useState<string | null>(null);
  if (!m || !url) return <Missing path={path} />;
  return (
    <div className="flex h-full flex-col">
      <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto bg-[repeating-conic-gradient(var(--color-muted)_0%_25%,transparent_0%_50%)] bg-[length:16px_16px] p-4">
        <img
          src={url}
          alt={path}
          className="max-h-full max-w-full rounded-sm object-contain shadow"
          onLoad={(e) =>
            setDims(`${e.currentTarget.naturalWidth}×${e.currentTarget.naturalHeight}`)
          }
        />
      </div>
      <InfoBar>
        {dims ? `${dims} px · ` : ""}
        {formatBytes(m.size)} · {m.mimeType}
      </InfoBar>
    </div>
  );
}

// --- Video / audio -----------------------------------------------------------

function VideoView({ path, host }: ViewerProps) {
  const m = meta(host, path);
  const url = useBlobUrl(host, path, m?.mimeType ?? "video/mp4");
  if (!m || !url) return <Missing path={path} />;
  return (
    <div className="flex h-full flex-col">
      <div className="flex min-h-0 flex-1 items-center justify-center bg-black/90 p-2">
        {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
        <video src={url} controls className="max-h-full max-w-full" />
      </div>
      <InfoBar>
        {formatBytes(m.size)} · {m.mimeType} — playback depends on system codecs; if
        black, use Save-as and an external player
      </InfoBar>
    </div>
  );
}

function AudioView({ path, host }: ViewerProps) {
  const m = meta(host, path);
  const url = useBlobUrl(host, path, m?.mimeType ?? "audio/mpeg");
  if (!m || !url) return <Missing path={path} />;
  return (
    <div className="flex h-full flex-col">
      <div className="flex min-h-0 flex-1 items-center justify-center p-6">
        {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
        <audio src={url} controls className="w-full max-w-xl" />
      </div>
      <InfoBar>
        {formatBytes(m.size)} · {m.mimeType}
      </InfoBar>
    </div>
  );
}

// --- PDF ----------------------------------------------------------------------

function PdfView({ path, host }: ViewerProps) {
  const m = meta(host, path);
  const url = useBlobUrl(host, path, "application/pdf");
  if (!m || !url) return <Missing path={path} />;
  return (
    <div className="flex h-full flex-col">
      <object data={url} type="application/pdf" className="min-h-0 w-full flex-1">
        <div className="flex h-full items-center justify-center p-6 text-center text-sm text-muted-foreground">
          <span>
            This system's webview can't render PDFs inline — use Save-as in the
            panel header and open it externally, or ask the model to extract
            the text/pages with Python.
          </span>
        </div>
      </object>
      <InfoBar>
        {formatBytes(m.size)} · application/pdf
      </InfoBar>
    </div>
  );
}

// --- Plugins ------------------------------------------------------------------

export const imageViewer: ViewerPlugin = {
  id: "image",
  displayName: "Image",
  // Beats the file viewer's generic image handling (50).
  match: (f: FileMeta) => (f.mimeType.startsWith("image/") ? 100 : null),
  component: ImageView,
};

export const videoViewer: ViewerPlugin = {
  id: "video",
  displayName: "Video",
  match: (f: FileMeta) => (f.mimeType.startsWith("video/") ? 100 : null),
  component: VideoView,
};

export const audioViewer: ViewerPlugin = {
  id: "audio",
  displayName: "Audio",
  match: (f: FileMeta) => (f.mimeType.startsWith("audio/") ? 100 : null),
  component: AudioView,
};

export const pdfViewer: ViewerPlugin = {
  id: "pdf",
  displayName: "PDF",
  match: (f: FileMeta) => (f.mimeType === "application/pdf" ? 100 : null),
  component: PdfView,
};

export const mediaExtension = {
  id: "media",
  viewers: [imageViewer, videoViewer, audioViewer, pdfViewer],
};
