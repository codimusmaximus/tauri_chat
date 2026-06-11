// The workspace panel shell: header (back/forward, file name, "open as…"
// viewer switcher, files-tree toggle, pin, save-as, close), an optional
// file-browser sidebar, and the viewer slot. All state transitions live in
// state.ts; viewer selection in registry.ts.

import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  DownloadIcon,
  PanelRightOpenIcon,
  PinIcon,
  PinOffIcon,
  XIcon,
} from "lucide-react";

import { TooltipIconButton } from "@/components/assistant-ui/tooltip-icon-button";
import { Button } from "@/components/ui/button";
import { getCurrentThreadId, subscribeCurrentThread } from "@/lib/thinking";
import * as ws from "@/lib/workspace";
import { cn } from "@/lib/utils";

import { host } from "./host";
import { candidateViewers, pickViewer } from "./registry";
import {
  goBack,
  goForward,
  hydrateThread,
  setCurrentViewer,
  setPanelOpen,
  setPinned,
  usePanelState,
} from "./state";

const MIN_W = 320;
const MAX_W_FRACTION = 0.7;
const DEFAULT_W = 520;
const WIDTH_KEY = "workspace-panel-width";

function useWorkspaceTick(): number {
  const [tick, setTick] = useState(0);
  useEffect(() => ws.subscribe(() => setTick((t) => t + 1)), []);
  return tick;
}

/** Floating opener shown while the panel is closed (top-right of the chat). */
export function PanelToggleButton() {
  const state = usePanelState();
  const tick = useWorkspaceTick();
  const fileCount = useMemo(() => ws.listFiles().length, [tick]);

  if (state.open) return null;
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      onClick={() => setPanelOpen(true)}
      className="absolute right-3 top-3 z-20 h-8 gap-1.5 px-2.5 shadow-sm"
      aria-label="Open workspace panel"
    >
      <PanelRightOpenIcon className="size-4" />
      {fileCount > 0 && (
        <span className="text-xs font-medium tabular-nums">{fileCount}</span>
      )}
    </Button>
  );
}

export function WorkspacePanel() {
  const state = usePanelState();
  const tick = useWorkspaceTick();
  const [width, setWidth] = useState(() => {
    const saved = Number(localStorage.getItem(WIDTH_KEY));
    return Number.isFinite(saved) && saved >= MIN_W ? saved : DEFAULT_W;
  });
  const dragging = useRef(false);

  // Restore persisted panel state when the active thread changes.
  useEffect(() => {
    const hydrate = () => void hydrateThread(getCurrentThreadId());
    hydrate();
    return subscribeCurrentThread(hydrate);
  }, []);

  const entry = state.stack[state.index];
  const meta = useMemo(
    () => (entry ? ws.listFiles().find((f) => f.path === entry.path) : undefined),
    [entry, tick],
  );
  const candidates = useMemo(() => (meta ? candidateViewers(meta) : []), [meta]);
  const viewer = meta ? pickViewer(meta, entry?.viewerId) : undefined;

  if (!state.open) return null;

  const onDragStart = (e: React.PointerEvent) => {
    dragging.current = true;
    const startX = e.clientX;
    const startW = width;
    const onMove = (ev: PointerEvent) => {
      if (!dragging.current) return;
      const maxW = window.innerWidth * MAX_W_FRACTION;
      const w = Math.min(maxW, Math.max(MIN_W, startW + (startX - ev.clientX)));
      setWidth(w);
    };
    const onUp = () => {
      dragging.current = false;
      setWidth((w) => {
        localStorage.setItem(WIDTH_KEY, String(Math.round(w)));
        return w;
      });
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const fileName = entry ? (entry.path.split("/").pop() ?? entry.path) : "Workspace";

  return (
    <div className="relative flex h-full shrink-0 border-l bg-card/30" style={{ width }}>
      <div
        role="separator"
        aria-orientation="vertical"
        onPointerDown={onDragStart}
        className="absolute inset-y-0 -left-1 z-20 w-2 cursor-col-resize hover:bg-primary/20"
      />
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex shrink-0 items-center gap-1 border-b px-2 py-1.5">
          <TooltipIconButton
            tooltip="Back"
            side="bottom"
            type="button"
            variant="ghost"
            className="size-7"
            disabled={state.index <= 0}
            onClick={goBack}
          >
            <ArrowLeftIcon className="size-3.5" />
          </TooltipIconButton>
          <TooltipIconButton
            tooltip="Forward"
            side="bottom"
            type="button"
            variant="ghost"
            className="size-7"
            disabled={state.index >= state.stack.length - 1}
            onClick={goForward}
          >
            <ArrowRightIcon className="size-3.5" />
          </TooltipIconButton>

          <span
            className="min-w-0 flex-1 truncate px-1 font-mono text-xs"
            title={entry?.path ?? "Workspace"}
          >
            {fileName}
          </span>

          {entry && candidates.length > 1 && viewer && (
            <select
              value={viewer.id}
              onChange={(e) => setCurrentViewer(e.target.value)}
              aria-label="Open as"
              className="h-7 rounded-md border bg-background px-1.5 text-xs outline-none"
            >
              {candidates.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.displayName}
                </option>
              ))}
            </select>
          )}

          <TooltipIconButton
            tooltip={state.pinned ? "Unpin view" : "Pin view (block model navigation)"}
            side="bottom"
            type="button"
            variant="ghost"
            className={cn("size-7", state.pinned && "text-primary")}
            onClick={() => setPinned(!state.pinned)}
          >
            {state.pinned ? <PinIcon className="size-3.5" /> : <PinOffIcon className="size-3.5" />}
          </TooltipIconButton>
          {entry && (
            <TooltipIconButton
              tooltip="Save as…"
              side="bottom"
              type="button"
              variant="ghost"
              className="size-7"
              disabled={!meta}
              onClick={() => void ws.saveFileAs(entry.path).catch(console.error)}
            >
              <DownloadIcon className="size-3.5" />
            </TooltipIconButton>
          )}
          <TooltipIconButton
            tooltip="Close panel"
            side="bottom"
            type="button"
            variant="ghost"
            className="size-7"
            onClick={() => setPanelOpen(false)}
          >
            <XIcon className="size-3.5" />
          </TooltipIconButton>
        </div>

        <div className="min-h-0 flex-1">
          {!entry ? (
            <div className="flex h-full items-center justify-center p-6 text-center text-sm text-muted-foreground">
              <span>
                Pick a file from <strong>Files</strong> in the sidebar, or let
                the model show something here.
              </span>
            </div>
          ) : !meta ? (
            <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
              <span>
                <code>{entry.path}</code> is no longer in the workspace.
              </span>
            </div>
          ) : viewer ? (
            <viewer.component
              key={`${entry.path}:${viewer.id}`}
              path={entry.path}
              options={entry.options ?? {}}
              host={host}
            />
          ) : (
            <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
              No viewer can open this file.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
