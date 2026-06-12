// Network graph viewer — phase 4 of docs/WORKSPACE_PANEL.md, and the proof
// of the extension architecture: this folder + one manifest line.
//
// Renders either:
//   - `*.graph.json` (networkx node-link export) — bids highest for those
//   - any .md file — bids low, so "open as… → Graph" shows the whole notes
//     wikilink network with the current note highlighted
//
// Interactions: wheel + button zoom, fit, background pan, node drag, node
// click opens the note, edge hover/click highlights and inspects the link.

import { useEffect, useMemo, useRef, useState } from "react";
import { MaximizeIcon, MinusIcon, PlusIcon, XIcon } from "lucide-react";

import type { FileMeta, ViewerPlugin, ViewerProps } from "@/workspace/types";

import { layoutGraph, type Point } from "./layout";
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

const ZOOM_STEP = 1.3;
const MIN_W = W / 8;
const MAX_W = W * 4;

type EdgeRef = { index: number; source: string; target: string };

function GraphCanvas({
  graph,
  currentPath,
  host,
}: {
  graph: Graph;
  currentPath: string;
  host: ViewerProps["host"];
}) {
  const layout = useMemo(() => layoutGraph(graph, { width: W, height: H }), [graph]);
  const degrees = useMemo(() => degreeMap(graph), [graph]);

  // User-dragged node positions override the computed layout; reset when the
  // graph itself changes (files edited).
  const [dragOverrides, setDragOverrides] = useState<Map<string, Point>>(new Map());
  useEffect(() => setDragOverrides(new Map()), [graph]);
  const pos = (id: string): Point | undefined => dragOverrides.get(id) ?? layout.get(id);

  const [view, setView] = useState({ x: 0, y: 0, w: W, h: H });
  const [hoverNode, setHoverNode] = useState<string | null>(null);
  const [hoverEdge, setHoverEdge] = useState<number | null>(null);
  const [selectedEdge, setSelectedEdge] = useState<EdgeRef | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const panRef = useRef<{ startX: number; startY: number; view: typeof view } | null>(null);
  const nodeDragRef = useRef<{
    id: string;
    startX: number;
    startY: number;
    startPos: Point;
    moved: boolean;
  } | null>(null);

  const unitsPerPixel = () => {
    const rect = svgRef.current?.getBoundingClientRect();
    return rect ? view.w / rect.width : 1;
  };

  const zoom = (factor: number, cx?: number, cy?: number) => {
    setView((v) => {
      const w = Math.min(MAX_W, Math.max(MIN_W, v.w * factor));
      const h = (w / W) * H;
      const px = cx ?? v.x + v.w / 2;
      const py = cy ?? v.y + v.h / 2;
      return {
        x: px - ((px - v.x) / v.w) * w,
        y: py - ((py - v.y) / v.h) * h,
        w,
        h,
      };
    });
  };

  const onWheel = (e: React.WheelEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const px = view.x + ((e.clientX - rect.left) / rect.width) * view.w;
    const py = view.y + ((e.clientY - rect.top) / rect.height) * view.h;
    zoom(e.deltaY > 0 ? ZOOM_STEP : 1 / ZOOM_STEP, px, py);
  };

  const onPointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    panRef.current = { startX: e.clientX, startY: e.clientY, view };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onPointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const drag = nodeDragRef.current;
    if (drag) {
      const upp = unitsPerPixel();
      const dx = (e.clientX - drag.startX) * upp;
      const dy = (e.clientY - drag.startY) * upp;
      if (Math.abs(dx) + Math.abs(dy) > 0.5) drag.moved = true;
      setDragOverrides((m) => {
        const next = new Map(m);
        next.set(drag.id, { x: drag.startPos.x + dx, y: drag.startPos.y + dy });
        return next;
      });
      return;
    }
    const pan = panRef.current;
    if (!pan) return;
    const rect = e.currentTarget.getBoundingClientRect();
    setView({
      ...pan.view,
      x: pan.view.x - ((e.clientX - pan.startX) / rect.width) * pan.view.w,
      y: pan.view.y - ((e.clientY - pan.startY) / rect.height) * pan.view.h,
    });
  };
  const onPointerUp = () => {
    panRef.current = null;
    nodeDragRef.current = null;
  };

  const startNodeDrag = (e: React.PointerEvent, id: string) => {
    e.stopPropagation();
    const p = pos(id);
    if (!p) return;
    nodeDragRef.current = {
      id,
      startX: e.clientX,
      startY: e.clientY,
      startPos: p,
      moved: false,
    };
    svgRef.current?.setPointerCapture(e.pointerId);
  };

  // Neighbor highlighting: node hover spotlights its links; edge hover/select
  // spotlights its two endpoints.
  const spotlight = useMemo(() => {
    if (hoverNode) {
      const set = new Set<string>([hoverNode]);
      for (const e of graph.edges) {
        if (e.source === hoverNode) set.add(e.target);
        if (e.target === hoverNode) set.add(e.source);
      }
      return set;
    }
    const edge =
      hoverEdge !== null ? graph.edges[hoverEdge] : selectedEdge ? selectedEdge : null;
    if (edge) return new Set<string>([edge.source, edge.target]);
    return null;
  }, [graph, hoverNode, hoverEdge, selectedEdge]);

  const labelOf = (id: string) => graph.nodes.find((n) => n.id === id)?.label ?? id;
  const pathOf = (id: string) => graph.nodes.find((n) => n.id === id)?.path;

  return (
    <div className="flex h-full flex-col">
      <div className="flex shrink-0 items-center gap-2 border-b bg-muted/30 px-2 py-1 text-[10px] text-muted-foreground">
        <span className="tabular-nums">
          {graph.nodes.length} nodes · {graph.edges.length} links
        </span>
        <button
          type="button"
          title="Zoom in"
          onClick={() => zoom(1 / ZOOM_STEP)}
          className="rounded border bg-background p-0.5 hover:bg-muted"
        >
          <PlusIcon className="size-3" />
        </button>
        <button
          type="button"
          title="Zoom out"
          onClick={() => zoom(ZOOM_STEP)}
          className="rounded border bg-background p-0.5 hover:bg-muted"
        >
          <MinusIcon className="size-3" />
        </button>
        <button
          type="button"
          title="Fit"
          onClick={() => setView({ x: 0, y: 0, w: W, h: H })}
          className="rounded border bg-background p-0.5 hover:bg-muted"
        >
          <MaximizeIcon className="size-3" />
        </button>
        {selectedEdge ? (
          <span className="flex min-w-0 items-center gap-1">
            <span className="truncate">
              link: <b>{labelOf(selectedEdge.source)}</b> → <b>{labelOf(selectedEdge.target)}</b>
            </span>
            {pathOf(selectedEdge.source) && (
              <button
                type="button"
                onClick={() => host.panel.open(pathOf(selectedEdge.source)!)}
                className="rounded border bg-background px-1 hover:bg-muted"
              >
                open source
              </button>
            )}
            {pathOf(selectedEdge.target) && (
              <button
                type="button"
                onClick={() => host.panel.open(pathOf(selectedEdge.target)!)}
                className="rounded border bg-background px-1 hover:bg-muted"
              >
                open target
              </button>
            )}
            <button
              type="button"
              title="Clear selection"
              onClick={() => setSelectedEdge(null)}
              className="rounded border bg-background p-0.5 hover:bg-muted"
            >
              <XIcon className="size-3" />
            </button>
          </span>
        ) : (
          <span className="truncate">
            scroll/buttons zoom · drag background to pan · drag nodes to arrange · click a
            link to inspect
          </span>
        )}
      </div>
      <svg
        ref={svgRef}
        className="min-h-0 flex-1 cursor-grab touch-none select-none active:cursor-grabbing"
        viewBox={`${view.x} ${view.y} ${view.w} ${view.h}`}
        onWheel={onWheel}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onClick={() => setSelectedEdge(null)}
      >
        {graph.edges.map((e, i) => {
          const a = pos(e.source);
          const b = pos(e.target);
          if (!a || !b) return null;
          const active =
            hoverEdge === i ||
            (selectedEdge && selectedEdge.source === e.source && selectedEdge.target === e.target);
          const dim = spotlight && !(spotlight.has(e.source) && spotlight.has(e.target));
          return (
            <g key={i}>
              <line
                x1={a.x}
                y1={a.y}
                x2={b.x}
                y2={b.y}
                className={
                  active ? "stroke-primary" : dim ? "stroke-border/40" : "stroke-border"
                }
                strokeWidth={active ? 2.5 : 1.2}
              />
              {/* Invisible fat hit-area so links are actually hoverable/clickable. */}
              <line
                x1={a.x}
                y1={a.y}
                x2={b.x}
                y2={b.y}
                stroke="transparent"
                strokeWidth={12}
                className="cursor-pointer"
                onPointerEnter={() => setHoverEdge(i)}
                onPointerLeave={() => setHoverEdge(null)}
                onClick={(ev) => {
                  ev.stopPropagation();
                  setSelectedEdge({ index: i, source: e.source, target: e.target });
                }}
              />
            </g>
          );
        })}
        {graph.nodes.map((node) => {
          const p = pos(node.id);
          if (!p) return null;
          const r = 5 + Math.min(9, (degrees.get(node.id) ?? 0) * 1.5);
          const isCurrent = node.path === currentPath;
          const dim = spotlight && !spotlight.has(node.id);
          return (
            <g
              key={node.id}
              transform={`translate(${p.x},${p.y})`}
              className={node.path ? "cursor-pointer" : "cursor-move"}
              opacity={dim ? 0.25 : 1}
              onPointerEnter={() => setHoverNode(node.id)}
              onPointerLeave={() => setHoverNode(null)}
              onPointerDown={(e) => startNodeDrag(e, node.id)}
              onClick={(e) => {
                e.stopPropagation();
                // A drag that moved shouldn't count as a click-to-open.
                if (nodeDragRef.current?.moved) return;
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
  modelHint:
    "pass any .md path with viewer:'graph' to show the whole wikilinked notes network; " +
    "computed graphs go to *.graph.json (networkx: json.dump(nx.node_link_data(G), open('x.graph.json','w'))) and open here automatically.",
};

export const graphExtension = {
  id: "graph",
  viewers: [graphViewer],
};
