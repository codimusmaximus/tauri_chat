import { useEffect, useState } from "react";
import { useAuiState } from "@assistant-ui/react";
import {
  CheckIcon,
  CopyIcon,
  DownloadIcon,
  FolderOpenIcon,
  FolderIcon,
  Trash2Icon,
} from "lucide-react";

import { TooltipIconButton } from "@/components/assistant-ui/tooltip-icon-button";
import { Popover, PopoverTrigger, PopoverContent } from "@/components/ui/popover";
import { Button } from "@/components/ui/button";
import * as ws from "@/lib/workspace";
import { cn } from "@/lib/utils";

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function useWorkspaceFiles(): ws.FileEntry[] {
  const [files, setFiles] = useState<ws.FileEntry[]>(() => ws.listFiles());
  useEffect(() => {
    const refresh = () => setFiles(ws.listFiles());
    refresh();
    return ws.subscribe(refresh);
  }, []);
  return files;
}

export function WorkspaceFilesButton() {
  const threadId = useAuiState((s) => s.threadListItem.id) ?? null;
  const files = useWorkspaceFiles();
  const [open, setOpen] = useState(false);
  const [absPath, setAbsPath] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  // Resolve the on-disk folder for the current thread lazily — only when the
  // popover is opened (and only once per thread).
  useEffect(() => {
    if (!open || !threadId) return;
    let cancelled = false;
    (async () => {
      const { appDataDir, join } = await import("@tauri-apps/api/path");
      const base = await appDataDir();
      const safe = threadId.replace(/[\\/]/g, "_");
      const p = await join(base, "workspace", safe);
      if (!cancelled) setAbsPath(p);
    })().catch((err) => console.error("[workspace-files] path resolve", err));
    return () => {
      cancelled = true;
    };
  }, [open, threadId]);

  const reveal = async () => {
    if (!absPath) return;
    try {
      const { revealItemInDir, openPath } = await import(
        "@tauri-apps/plugin-opener"
      );
      // revealItemInDir wants a file path on some platforms; for an empty
      // workspace there's no file to reveal, so fall back to opening the
      // folder itself.
      if (files.length > 0) {
        const { join } = await import("@tauri-apps/api/path");
        const first = await join(absPath, files[0]!.path.replace(/^\//, ""));
        await revealItemInDir(first);
      } else {
        await openPath(absPath);
      }
    } catch (err) {
      console.error("[workspace-files] reveal failed", err);
    }
  };

  const copyPath = async () => {
    if (!absPath) return;
    try {
      await navigator.clipboard.writeText(absPath);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch (err) {
      console.error("[workspace-files] copy failed", err);
    }
  };

  const onSaveAs = async (path: string) => {
    try {
      await ws.saveFileAs(path);
    } catch (err) {
      console.error("[workspace-files] save-as failed", err);
    }
  };

  const onDelete = (path: string) => {
    try {
      ws.deleteFile(path);
    } catch (err) {
      console.error("[workspace-files] delete failed", err);
    }
  };

  const tooltip = files.length === 0 ? "Workspace (empty)" : `Workspace (${files.length})`;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <TooltipIconButton
            tooltip={tooltip}
            side="top"
            type="button"
            variant="ghost"
            className={cn(
              "h-8 gap-1 rounded-full px-2.5",
              files.length > 0 ? "text-foreground" : "text-muted-foreground",
            )}
            aria-label={tooltip}
          />
        }
      >
        <FolderIcon className="size-4" />
        {files.length > 0 && (
          <span className="text-xs font-medium tabular-nums">
            {files.length}
          </span>
        )}
      </PopoverTrigger>
      <PopoverContent
        align="start"
        side="top"
        className="w-80 max-w-[calc(100vw-2rem)] p-0"
      >
        <div className="flex items-center justify-between gap-2 border-b px-3 py-2">
          <div className="flex min-w-0 flex-col">
            <span className="text-sm font-medium">Workspace files</span>
            <span className="text-xs text-muted-foreground">
              {files.length} file{files.length === 1 ? "" : "s"} ·{" "}
              {formatBytes(files.reduce((s, f) => s + f.size, 0))}
            </span>
          </div>
        </div>

        <div className="max-h-72 overflow-y-auto py-1">
          {files.length === 0 ? (
            <div className="px-3 py-6 text-center text-xs text-muted-foreground">
              No files yet. Tools like <code>run_python</code> and{" "}
              <code>write_file</code> add files here.
            </div>
          ) : (
            files.map((f) => (
              <div
                key={f.path}
                className="group flex items-center gap-2 px-3 py-1.5 hover:bg-accent/50"
              >
                <div className="min-w-0 flex-1">
                  <div className="truncate font-mono text-xs">{f.path}</div>
                  <div className="text-[10px] text-muted-foreground">
                    {formatBytes(f.size)} · {f.mimeType}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100">
                  <TooltipIconButton
                    tooltip="Save as…"
                    side="top"
                    type="button"
                    variant="ghost"
                    className="size-7"
                    onClick={() => onSaveAs(f.path)}
                  >
                    <DownloadIcon className="size-3.5" />
                  </TooltipIconButton>
                  <TooltipIconButton
                    tooltip="Delete"
                    side="top"
                    type="button"
                    variant="ghost"
                    className="size-7 text-destructive"
                    onClick={() => onDelete(f.path)}
                  >
                    <Trash2Icon className="size-3.5" />
                  </TooltipIconButton>
                </div>
              </div>
            ))
          )}
        </div>

        <div className="border-t bg-muted/30 px-3 py-2">
          <div className="mb-1.5 flex items-center justify-between gap-2">
            <span className="text-[10px] uppercase tracking-wide text-muted-foreground">
              Folder
            </span>
            <div className="flex gap-1">
              <TooltipIconButton
                tooltip={copied ? "Copied!" : "Copy path"}
                side="top"
                type="button"
                variant="ghost"
                className="size-7"
                onClick={copyPath}
                disabled={!absPath}
              >
                {copied ? (
                  <CheckIcon className="size-3.5" />
                ) : (
                  <CopyIcon className="size-3.5" />
                )}
              </TooltipIconButton>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 gap-1.5 px-2"
                onClick={reveal}
                disabled={!absPath}
              >
                <FolderOpenIcon className="size-3.5" />
                Reveal
              </Button>
            </div>
          </div>
          <div
            className="break-all font-mono text-[10px] text-muted-foreground"
            title={absPath ?? ""}
          >
            {absPath ?? "Resolving…"}
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}
