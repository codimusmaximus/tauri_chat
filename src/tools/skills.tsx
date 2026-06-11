// Skills: reusable how-to playbooks as markdown files. `search_skills` finds
// the relevant ones and returns their FULL content — that content lands in
// the model's context via the tool result, which is the whole point.
//
// Two sources, merged:
//   - global library:  ~/.config/ai-playground/skills/*.md  (next to the
//     app config; shared across projects)
//   - project skills:  /skills/*.md in the current workspace
//
// Optional frontmatter (---\nname: …\ndescription: …\n---) improves match
// quality and the listing; files without it match on filename + body.

import {
  makeAssistantTool,
  makeAssistantToolUI,
} from "@assistant-ui/react";
import { GraduationCap } from "lucide-react";

import * as ws from "@/lib/workspace";

type Args = { query: string; max_results?: number };
type Skill = {
  name: string;
  description: string;
  source: "global" | "project";
  path: string;
  content: string;
};
type Result = { matches: Skill[]; searched: number };

const MAX_CONTENT_CHARS = 12_000;

const PARAMETERS = {
  type: "object",
  properties: {
    query: {
      type: "string",
      description:
        "Keywords describing the task, e.g. 'forensics phone extraction triage' or 'excel report'.",
    },
    max_results: {
      type: "integer",
      description: "Maximum skills to return. Defaults to 3.",
    },
  },
  required: ["query"],
  additionalProperties: false,
} as const;

function parseFrontmatter(raw: string): {
  name?: string;
  description?: string;
  body: string;
} {
  const m = raw.match(/^---\n([\s\S]*?)\n---\n?/);
  if (!m) return { body: raw };
  const meta: Record<string, string> = {};
  for (const line of m[1]!.split("\n")) {
    const kv = line.match(/^(\w+):\s*(.+)$/);
    if (kv) meta[kv[1]!.toLowerCase()] = kv[2]!.trim();
  }
  return {
    name: meta.name,
    description: meta.description,
    body: raw.slice(m[0].length),
  };
}

function score(skill: Skill, terms: string[]): number {
  const name = skill.name.toLowerCase();
  const desc = skill.description.toLowerCase();
  const body = skill.content.toLowerCase();
  let total = 0;
  for (const term of terms) {
    if (name.includes(term)) total += 5;
    if (desc.includes(term)) total += 3;
    if (body.includes(term)) total += 1;
  }
  return total;
}

async function globalSkills(): Promise<Skill[]> {
  try {
    const { homeDir, join } = await import("@tauri-apps/api/path");
    const { readDir, readTextFile } = await import("@tauri-apps/plugin-fs");
    const dir = await join(await homeDir(), ".config", "ai-playground", "skills");
    const entries = await readDir(dir).catch(() => []);
    const out: Skill[] = [];
    for (const e of entries) {
      if (!e.isFile || !e.name.toLowerCase().endsWith(".md")) continue;
      const path = await join(dir, e.name);
      const raw = await readTextFile(path);
      const { name, description, body } = parseFrontmatter(raw);
      out.push({
        name: name ?? e.name.replace(/\.md$/i, ""),
        description: description ?? "",
        source: "global",
        path,
        content: body.slice(0, MAX_CONTENT_CHARS),
      });
    }
    return out;
  } catch {
    return [];
  }
}

function projectSkills(): Skill[] {
  const out: Skill[] = [];
  for (const f of ws.listFiles()) {
    if (!f.path.toLowerCase().startsWith("/skills/")) continue;
    if (!f.path.toLowerCase().endsWith(".md")) continue;
    try {
      const raw = ws.readFile(f.path);
      const { name, description, body } = parseFrontmatter(raw);
      out.push({
        name: name ?? (f.path.split("/").pop() ?? f.path).replace(/\.md$/i, ""),
        description: description ?? "",
        source: "project",
        path: f.path,
        content: body.slice(0, MAX_CONTENT_CHARS),
      });
    } catch {
      // unreadable file — skip
    }
  }
  return out;
}

export const SearchSkillsTool = makeAssistantTool<Args, Result>({
  type: "frontend",
  toolName: "search_skills",
  description:
    "Search the skill library (markdown how-to playbooks) and load the best matches into context. " +
    "Skills live globally in ~/.config/ai-playground/skills/*.md and per-project in /skills/*.md. " +
    "Call this BEFORE starting a non-trivial domain task (forensic triage, report formats, dataset workflows) — " +
    "if a skill matches, follow its instructions. Returns full skill content; empty matches mean no skill exists yet " +
    "(you can write one to /skills/ when the user confirms a workflow is worth keeping).",
  parameters: PARAMETERS as never,
  execute: async ({ query, max_results }) => {
    const limit =
      typeof max_results === "number" && max_results > 0 ? Math.min(max_results, 10) : 3;
    const terms = query
      .toLowerCase()
      .split(/\s+/)
      .filter((t) => t.length > 1);
    const all = [...(await globalSkills()), ...projectSkills()];
    const matches = all
      .map((s) => ({ s, score: score(s, terms) }))
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
      .map((x) => x.s);
    return { matches, searched: all.length };
  },
});

export const SearchSkillsToolUI = makeAssistantToolUI<Args, Result>({
  toolName: "search_skills",
  render: ({ args, result, isError, status }) => {
    const running = status.type === "running";
    return (
      <div className="my-2 rounded-lg border bg-card text-card-foreground">
        <div className="flex items-center gap-2 px-3 py-2 text-xs">
          <GraduationCap className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="shrink-0 font-medium">skills</span>
          <span className="min-w-0 flex-1 truncate text-muted-foreground">
            {args?.query ?? ""}
          </span>
          {running && (
            <span className="shrink-0 text-[10px] uppercase tracking-wide text-amber-500">
              searching
            </span>
          )}
          {!running && !isError && result && (
            <span className="max-w-[55%] shrink-0 truncate text-muted-foreground">
              {result.matches.length === 0
                ? `no matches (${result.searched} skills)`
                : result.matches.map((m) => m.name).join(", ")}
            </span>
          )}
        </div>
        {isError && (
          <pre className="border-t bg-destructive/10 px-3 py-2 text-xs whitespace-pre-wrap text-destructive">
            {typeof result === "string" ? result : JSON.stringify(result)}
          </pre>
        )}
      </div>
    );
  },
});
