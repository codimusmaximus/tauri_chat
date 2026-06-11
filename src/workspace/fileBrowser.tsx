// File browser for the panel: workspace files as a folder tree. Clicking a
// file opens it in the viewer (a user-source navigation). Shown as the
// panel's empty state and as a toggleable sidebar next to the viewer.

import { useEffect, useMemo, useState } from "react";
import { ChevronDownIcon, ChevronRightIcon, FileIcon, FolderIcon } from "lucide-react";

import * as ws from "@/lib/workspace";
import { cn } from "@/lib/utils";

import { userOpenInPanel } from "./host";
import { isFolderExpanded, toggleFolder, usePanelState } from "./state";

type Folder = {
  name: string;
  folders: Map<string, Folder>;
  files: ws.FileEntry[];
};

function buildTree(files: ws.FileEntry[]): Folder {
  const root: Folder = { name: "", folders: new Map(), files: [] };
  for (const f of files) {
    const parts = f.path.replace(/^\//, "").split("/");
    let node = root;
    for (const dir of parts.slice(0, -1)) {
      let child = node.folders.get(dir);
      if (!child) {
        child = { name: dir, folders: new Map(), files: [] };
        node.folders.set(dir, child);
      }
      node = child;
    }
    node.files.push(f);
  }
  return root;
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

export function FileBrowser({ activePath }: { activePath?: string }) {
  const [tick, setTick] = useState(0);
  useEffect(() => ws.subscribe(() => setTick((t) => t + 1)), []);
  // Folder expansion lives in the per-thread panel store (browser slice);
  // subscribing here re-renders the tree on toggle.
  usePanelState();

  const files = useMemo(() => ws.listFiles(), [tick]);
  const tree = useMemo(() => buildTree(files), [files]);

  if (files.length === 0) {
    return (
      <div className="flex h-full items-center justify-center p-6 text-center text-xs text-muted-foreground">
        <span>
          Workspace is empty. Add files via the folder button next to the
          composer, drop them on the chat, or let the model create some.
        </span>
      </div>
    );
  }

  return (
    <div className="h-full overflow-auto py-1 text-xs">
      <FolderContents folder={tree} parentPath="" depth={0} activePath={activePath} />
    </div>
  );
}

function FolderContents({
  folder,
  parentPath,
  depth,
  activePath,
}: {
  folder: Folder;
  parentPath: string;
  depth: number;
  activePath?: string;
}) {
  const sortedFolders = [...folder.folders.values()].sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  return (
    <>
      {sortedFolders.map((f) => (
        <FolderRow
          key={f.name}
          folder={f}
          path={`${parentPath}/${f.name}`}
          depth={depth}
          activePath={activePath}
        />
      ))}
      {folder.files.map((f) => {
        const active = f.path === activePath;
        return (
          <button
            key={f.path}
            type="button"
            onClick={() => userOpenInPanel(f.path)}
            title={`${f.path} · ${formatBytes(f.size)}`}
            className={cn(
              "flex w-full items-center gap-1.5 px-2 py-1 text-left hover:bg-accent/50",
              active && "bg-accent text-accent-foreground",
            )}
            style={{ paddingLeft: 8 + depth * 14 }}
          >
            <FileIcon className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1 truncate font-mono">
              {f.path.split("/").pop()}
            </span>
            <span className="shrink-0 text-[10px] text-muted-foreground">
              {formatBytes(f.size)}
            </span>
          </button>
        );
      })}
    </>
  );
}

function FolderRow({
  folder,
  path,
  depth,
  activePath,
}: {
  folder: Folder;
  path: string;
  depth: number;
  activePath?: string;
}) {
  const open = isFolderExpanded(path);
  return (
    <>
      <button
        type="button"
        onClick={() => toggleFolder(path)}
        className="flex w-full items-center gap-1.5 px-2 py-1 text-left hover:bg-accent/50"
        style={{ paddingLeft: 8 + depth * 14 }}
      >
        {open ? (
          <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" />
        ) : (
          <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground" />
        )}
        <FolderIcon className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="truncate font-medium">{folder.name}</span>
      </button>
      {open && (
        <FolderContents
          folder={folder}
          parentPath={path}
          depth={depth + 1}
          activePath={activePath}
        />
      )}
    </>
  );
}
