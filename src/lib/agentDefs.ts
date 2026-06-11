// Defined agents: markdown files whose frontmatter names them and whose BODY
// is the agent's system prompt. Each definition registers as its own tool
// (`agent_<slug>`) — see components/AgentTools.tsx. Generic and reusable by
// design: a definition describes a capability (describe images, review a
// file), not a one-off task.
//
// Sources, merged (project wins on slug collision):
//   - global library:  ~/.config/ai-playground/agents/*.md
//   - project agents:  /agents/*.md in the current workspace

import { useEffect, useState } from "react";

import { parseFrontmatter, slugify } from "./frontmatter";
import * as ws from "./workspace";

export type AgentDef = {
  name: string;
  slug: string;
  /** Registered tool name: agent_<slug>. */
  toolName: string;
  description: string;
  /** Optional model override (provider/model-id); default = config small_model. */
  model?: string;
  /** The agent's system prompt. */
  body: string;
  source: "global" | "project";
};

function toDef(
  raw: string,
  fallbackName: string,
  source: AgentDef["source"],
): AgentDef | null {
  const { meta, body } = parseFrontmatter(raw);
  const name = meta.name ?? fallbackName;
  const slug = slugify(name);
  if (!slug || !body.trim()) return null;
  return {
    name,
    slug,
    toolName: `agent_${slug}`,
    description: meta.description ?? `Defined agent "${name}".`,
    model: meta.model || undefined,
    body: body.trim(),
    source,
  };
}

async function loadGlobalDefs(): Promise<AgentDef[]> {
  try {
    const { homeDir, join } = await import("@tauri-apps/api/path");
    const { readDir, readTextFile } = await import("@tauri-apps/plugin-fs");
    const dir = await join(await homeDir(), ".config", "ai-playground", "agents");
    const entries = await readDir(dir).catch(() => []);
    const out: AgentDef[] = [];
    for (const e of entries) {
      if (!e.isFile || !e.name.toLowerCase().endsWith(".md")) continue;
      const raw = await readTextFile(await join(dir, e.name));
      const def = toDef(raw, e.name.replace(/\.md$/i, ""), "global");
      if (def) out.push(def);
    }
    return out;
  } catch {
    return [];
  }
}

function projectDefs(): AgentDef[] {
  const out: AgentDef[] = [];
  for (const f of ws.listFiles()) {
    const lower = f.path.toLowerCase();
    if (!lower.startsWith("/agents/") || !lower.endsWith(".md")) continue;
    try {
      const def = toDef(
        ws.readFile(f.path),
        (f.path.split("/").pop() ?? f.path).replace(/\.md$/i, ""),
        "project",
      );
      if (def) out.push(def);
    } catch {
      // unreadable — skip
    }
  }
  return out;
}

function merge(global: AgentDef[], project: AgentDef[]): AgentDef[] {
  const bySlug = new Map<string, AgentDef>();
  for (const d of global) bySlug.set(d.slug, d);
  for (const d of project) bySlug.set(d.slug, d); // project wins
  return [...bySlug.values()].sort((a, b) => a.slug.localeCompare(b.slug));
}

/** Live list of defined agents: global library + workspace /agents/. */
export function useAgentDefs(): AgentDef[] {
  const [globalDefs, setGlobalDefs] = useState<AgentDef[]>([]);
  const [defs, setDefs] = useState<AgentDef[]>([]);

  useEffect(() => {
    let cancelled = false;
    loadGlobalDefs().then((g) => {
      if (!cancelled) setGlobalDefs(g);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const recompute = () => setDefs(merge(globalDefs, projectDefs()));
    recompute();
    return ws.subscribe(recompute);
  }, [globalDefs]);

  return defs;
}

export const _testables = { toDef, merge };
