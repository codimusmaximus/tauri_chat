import { describe, expect, it } from "vitest";

import { layoutGraph } from "../layout";
import { buildNotesGraph, degreeMap, parseNodeLink, type Graph } from "../model";

describe("buildNotesGraph", () => {
  const files = [
    { path: "/notes/Jonas Berg.md", text: "Sold boat to [[Ukjent nummer]]. See [[Kari Moen]]." },
    { path: "/notes/Kari Moen.md", text: "Joined the trip with [[Jonas Berg]]." },
    { path: "/notes/Orphan.md", text: "No links here." },
  ];

  it("creates a node per note and an edge per wikilink", () => {
    const g = buildNotesGraph(files);
    const labels = g.nodes.map((n) => n.label).sort();
    expect(labels).toContain("Jonas Berg");
    expect(labels).toContain("Orphan");
    // Jonas→Kari and Kari→Jonas are distinct directed mentions but both
    // recorded; Jonas→Ukjent becomes a ghost edge.
    expect(g.edges).toHaveLength(3);
  });

  it("unresolved links become ghost nodes", () => {
    const g = buildNotesGraph(files);
    const ghost = g.nodes.find((n) => n.ghost);
    expect(ghost?.label).toBe("Ukjent nummer");
    expect(ghost?.path).toBeUndefined();
  });

  it("ignores self-links and duplicate edges", () => {
    const g = buildNotesGraph([
      { path: "/notes/A.md", text: "[[A]] [[B]] [[B]] again [[b]]" },
      { path: "/notes/B.md", text: "" },
    ]);
    expect(g.edges).toHaveLength(1);
    expect(g.edges[0]).toEqual({ source: "/notes/A.md", target: "/notes/B.md" });
  });
});

describe("parseNodeLink", () => {
  it("parses networkx node_link_data output", () => {
    const g = parseNodeLink(
      JSON.stringify({
        nodes: [{ id: "a" }, { id: "b", label: "Bee" }],
        links: [{ source: "a", target: "b" }],
      }),
    );
    expect(g.nodes.map((n) => n.label)).toEqual(["a", "Bee"]);
    expect(g.edges).toHaveLength(1);
  });

  it("accepts 'edges' as alias and drops edges to unknown nodes", () => {
    const g = parseNodeLink(
      JSON.stringify({
        nodes: [{ id: "a" }],
        edges: [
          { source: "a", target: "a" },
          { source: "a", target: "missing" },
        ],
      }),
    );
    expect(g.edges).toHaveLength(1);
  });

  it("throws on malformed documents", () => {
    expect(() => parseNodeLink("{}")).toThrow();
    expect(() => parseNodeLink("not json")).toThrow();
  });
});

describe("layoutGraph", () => {
  const graph: Graph = {
    nodes: [{ id: "a", label: "a" }, { id: "b", label: "b" }, { id: "c", label: "c" }],
    edges: [
      { source: "a", target: "b" },
      { source: "b", target: "c" },
    ],
  };

  it("positions every node with finite coordinates", () => {
    const pos = layoutGraph(graph);
    expect(pos.size).toBe(3);
    for (const p of pos.values()) {
      expect(Number.isFinite(p.x)).toBe(true);
      expect(Number.isFinite(p.y)).toBe(true);
    }
  });

  it("is deterministic", () => {
    const a = layoutGraph(graph);
    const b = layoutGraph(graph);
    expect(a).toEqual(b);
  });

  it("connected nodes end up closer than unconnected ones", () => {
    const star: Graph = {
      nodes: ["hub", "s1", "s2", "far"].map((id) => ({ id, label: id })),
      edges: [
        { source: "hub", target: "s1" },
        { source: "hub", target: "s2" },
      ],
    };
    const pos = layoutGraph(star);
    const d = (x: string, y: string) => {
      const a = pos.get(x)!;
      const b = pos.get(y)!;
      return Math.hypot(a.x - b.x, a.y - b.y);
    };
    expect(d("hub", "s1")).toBeLessThan(d("s1", "far"));
  });

  it("handles empty and single-node graphs", () => {
    expect(layoutGraph({ nodes: [], edges: [] }).size).toBe(0);
    expect(layoutGraph({ nodes: [{ id: "x", label: "x" }], edges: [] }).size).toBe(1);
  });
});

describe("degreeMap", () => {
  it("counts edges per node", () => {
    const g: Graph = {
      nodes: [{ id: "a", label: "a" }, { id: "b", label: "b" }],
      edges: [{ source: "a", target: "b" }],
    };
    const deg = degreeMap(g);
    expect(deg.get("a")).toBe(1);
    expect(deg.get("b")).toBe(1);
  });
});
