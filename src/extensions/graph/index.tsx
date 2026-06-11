// Network graph viewer — phase 4 of docs/WORKSPACE_PANEL.md, and the proof
// of the extension architecture: this folder + one manifest line.
//
// Renders either:
//   - `*.graph.json` (networkx node-link export) — bids highest for those
//   - any .md file — bids low, so "open as… → Graph" shows the whole notes
//     wikilink network with the current note highlighted
//
// Layout is deterministic (layout.ts); clicking a node with a workspace
// path opens it (a user gesture → panel navigation).

import { useEffect, useMemo, useRef, useState } from "react";

import type { FileMeta, ViewerPlugin, ViewerProps } from "@/workspace/types";

import { layoutGraph } from "./layout";
import { buildNotesGraph, degreeMap, parseNodeLink, type Graph } from "./model";

const W = 1000;
const H = 700;

function GraphViewer({ path, host }: ViewerProps) {
  const [tick, setTick] = useState(0);
  useEffect(() => host.files.subscribe(() => setTick((t) => t + 1)), [host]);

  const { graph, error } = useMemo((): { graph: Graph | null; error: string | null } => {
    try {
      if (path.toLowerCase().endsWith(".graph.json")) {
        return { graph: parseNodeLink(host.files.readText(path)), error: null };
      }
      const mdFiles = host.files
        .list()
        .filter((f) => f.path.toLowerCase().endsWith(".md"))
        .map((f) => ({ path: f.path, text: host.files.readText(f.path) }));
      return { graph: buildNotesGraph(mdFiles), error: null };
    } catch (err) {
      return { graph: null, error: err instanceof Error ? err.message : String(err) };
    }
  }, [host, path, tick]);

  if (error || !graph) {
    return (
      <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
        <span>Cannot read graph: {error}</span>
      </div>
    );
  }
  if (graph.nodes.length === 0) {
    return (
      <div className="flex h-full items-center justify-center p-6 text-center text-sm text-muted-foreground">
        <span>
          No notes yet — write linked notes to <code>/notes/</code> (with{" "}
          <code>[[wikilinks]]</code>) and the network appears here.
        </span>
      </div>
    );
  }
  return <GraphCanvas graph={graph} currentPath={path} host={host} />;
}

function GraphCanvas({
  graph,
  currentPath,
  host,
}: {
  graph: Graph;
  currentPath: string;
  host: ViewerProps["host"];
}) {
  const positions = useMemo(() => layoutGraph(graph, { width: W, height: H }), [graph]);
  const degrees = useMemo(() => degreeMap(graph), [graph]);
  const [view, setView] = useState({ x: 0, y: 0, w: W, h: H });
  const [hover, setHover] = useState<string | null>(null);
  const dragRef = useRef<{ startX: number; startY: number; view: typeof view } | null>(null);

  const onWheel = (e: React.WheelEvent<SVGSVGElement>) => {
    const factor = e.deltaY > 0 ? 1.15 : 1 / 1.15;
    setView((v) => {
      const w = Math.min(W * 4, Math.max(W / 8, v.w * factor));
      const h = (w / W) * H;
      // Zoom toward the cursor.
      const rect = e.currentTarget.getBoundingClientRect();
      const px = v.x + ((e.clientX - rect.left) / rect.width) * v.w;
      const py = v.y + ((e.clientY - rect.top) / rect.height) * v.h;
      return {
        x: px - ((px - v.x) / v.w) * w,
        y: py - ((py - v.y) / v.h) * h,
        w,
        h,
      };
    });
  };

  const onPointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    dragRef.current = { startX: e.clientX, startY: e.clientY, view };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onPointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    const rect = e.currentTarget.getBoundingClientRect();
    setView({
      ...drag.view,
      x: drag.view.x - ((e.clientX - drag.startX) / rect.width) * drag.view.w,
      y: drag.view.y - ((e.clientY - drag.startY) / rect.height) * drag.view.h,
    });
  };
  const onPointerUp = () => {
    dragRef.current = null;
  };

  const neighbors = useMemo(() => {
    if (!hover) return null;
    const set = new Set<string>([hover]);
    for (const e of graph.edges) {
      if (e.source === hover) set.add(e.target);
      if (e.target === hover) set.add(e.source);
    }
    return set;
  }, [graph, hover]);

  return (
    <div className="flex h-full flex-col">
      <div className="flex shrink-0 items-center gap-3 border-b bg-muted/30 px-3 py-1.5 text-[10px] text-muted-foreground">
        <span>
          {graph.nodes.length} nodes · {graph.edges.length} edges
        </span>
        <span>scroll to zoom · drag to pan · click a node to open it</span>
      </div>
      <svg
        className="min-h-0 flex-1 cursor-grab touch-none active:cursor-grabbing"
        viewBox={`${view.x} ${view.y} ${view.w} ${view.h}`}
        onWheel={onWheel}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
      >
        {graph.edges.map((e, i) => {
          const a = positions.get(e.source);
          const b = positions.get(e.target);
          if (!a || !b) return null;
          const dim = neighbors && !(neighbors.has(e.source) && neighbors.has(e.target));
          return (
            <line
              key={i}
              x1={a.x}
              y1={a.y}
              x2={b.x}
              y2={b.y}
              className={dim ? "stroke-border/40" : "stroke-border"}
              strokeWidth={1.2}
            />
          );
        })}
        {graph.nodes.map((node) => {
          const p = positions.get(node.id);
          if (!p) return null;
          const r = 5 + Math.min(9, (degrees.get(node.id) ?? 0) * 1.5);
          const isCurrent = node.path === currentPath;
          const dim = neighbors && !neighbors.has(node.id);
          return (
            <g
              key={node.id}
              transform={`translate(${p.x},${p.y})`}
              className={node.path ? "cursor-pointer" : "cursor-default"}
              opacity={dim ? 0.25 : 1}
              onPointerEnter={() => setHover(node.id)}
              onPointerLeave={() => setHover(null)}
              onClick={(e) => {
                e.stopPropagation();
                if (node.path) host.panel.open(node.path);
              }}
            >
              <circle
                r={r}
                className={
                  isCurrent
                    ? "fill-primary stroke-primary"
                    : node.ghost
                      ? "fill-background stroke-muted-foreground/60"
                      : "fill-muted-foreground/70 stroke-muted-foreground"
                }
                strokeWidth={1.5}
                strokeDasharray={node.ghost ? "3 2" : undefined}
              />
              <text
                y={r + 11}
                textAnchor="middle"
                className={
                  isCurrent
                    ? "fill-foreground text-[11px] font-semibold"
                    : "fill-muted-foreground text-[10px]"
                }
              >
                {node.label}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

export const graphViewer: ViewerPlugin = {
  id: "graph",
  displayName: "Graph",
  match: (file: FileMeta) => {
    if (file.path.toLowerCase().endsWith(".graph.json")) return 110;
    if (file.mimeType === "text/markdown") return 25; // "open as…" on notes
    return null;
  },
  component: GraphViewer,
};

export const graphExtension = {
  id: "graph",
  viewers: [graphViewer],
};
