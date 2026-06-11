// Deterministic force-directed layout — pure, dependency-free, synchronous.
// Fruchterman–Reingold-style: spring attraction along edges, pairwise
// repulsion, mild centering, cooling schedule. Nodes start on a circle (by
// index), so the same graph always lays out the same way — no randomness.
//
// O(n² · iterations); fine for the hundreds of notes/entities this renders.

import type { Graph } from "./model";

export type Point = { x: number; y: number };

export function layoutGraph(
  graph: Graph,
  opts: { width?: number; height?: number; iterations?: number } = {},
): Map<string, Point> {
  const width = opts.width ?? 1000;
  const height = opts.height ?? 700;
  const iterations = opts.iterations ?? 250;
  const n = graph.nodes.length;
  const pos = new Map<string, Point>();
  if (n === 0) return pos;

  const cx = width / 2;
  const cy = height / 2;
  const radius = Math.min(width, height) * 0.38;
  graph.nodes.forEach((node, i) => {
    const angle = (2 * Math.PI * i) / n;
    // Slight radius variation by index breaks the symmetry that would
    // otherwise trap regular structures in the initial ring.
    const r = radius * (0.6 + 0.4 * ((i * 7919) % n) / Math.max(1, n - 1));
    pos.set(node.id, { x: cx + r * Math.cos(angle), y: cy + r * Math.sin(angle) });
  });
  if (n === 1) return pos;

  const k = Math.sqrt((width * height) / n); // ideal edge length
  const ids = graph.nodes.map((node) => node.id);
  const disp = new Map<string, Point>();

  let temperature = Math.min(width, height) / 8;
  const cool = temperature / iterations;

  for (let iter = 0; iter < iterations; iter++) {
    for (const id of ids) disp.set(id, { x: 0, y: 0 });

    // Repulsion between every pair.
    for (let i = 0; i < n; i++) {
      const a = pos.get(ids[i]!)!;
      const da = disp.get(ids[i]!)!;
      for (let j = i + 1; j < n; j++) {
        const b = pos.get(ids[j]!)!;
        const db = disp.get(ids[j]!)!;
        let dx = a.x - b.x;
        let dy = a.y - b.y;
        let d2 = dx * dx + dy * dy;
        if (d2 < 0.01) {
          // Coincident nodes: nudge apart deterministically.
          dx = 0.1 * ((i % 3) - 1) || 0.1;
          dy = 0.1 * ((j % 3) - 1) || -0.1;
          d2 = dx * dx + dy * dy;
        }
        const d = Math.sqrt(d2);
        const force = (k * k) / d;
        da.x += (dx / d) * force;
        da.y += (dy / d) * force;
        db.x -= (dx / d) * force;
        db.y -= (dy / d) * force;
      }
    }

    // Spring attraction along edges.
    for (const e of graph.edges) {
      const a = pos.get(e.source);
      const b = pos.get(e.target);
      if (!a || !b) continue;
      const dx = a.x - b.x;
      const dy = a.y - b.y;
      const d = Math.max(0.1, Math.sqrt(dx * dx + dy * dy));
      const force = (d * d) / k;
      const da = disp.get(e.source)!;
      const db = disp.get(e.target)!;
      da.x -= (dx / d) * force;
      da.y -= (dy / d) * force;
      db.x += (dx / d) * force;
      db.y += (dy / d) * force;
    }

    // Mild pull toward the center keeps disconnected components on screen.
    for (const id of ids) {
      const p = pos.get(id)!;
      const d = disp.get(id)!;
      d.x += (cx - p.x) * 0.02;
      d.y += (cy - p.y) * 0.02;
    }

    // Apply, capped by temperature.
    for (const id of ids) {
      const p = pos.get(id)!;
      const d = disp.get(id)!;
      const len = Math.max(0.1, Math.sqrt(d.x * d.x + d.y * d.y));
      const cap = Math.min(len, temperature);
      p.x += (d.x / len) * cap;
      p.y += (d.y / len) * cap;
    }
    temperature = Math.max(0.5, temperature - cool);
  }

  return pos;
}
