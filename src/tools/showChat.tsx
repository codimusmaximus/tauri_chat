import { useMemo, useState } from "react";
import {
  makeAssistantTool,
  makeAssistantToolUI,
} from "@assistant-ui/react";
import { Eye, MessagesSquare, Search } from "lucide-react";

import { parseCsv } from "@/lib/csv";
import { cn } from "@/lib/utils";
import * as ws from "@/lib/workspace";

type Args = {
  path: string;
  role_col: string;
  content_col: string;
  name_col?: string;
  pov?: string;
  max_rows?: number;
};
type ChatMsg = {
  role: string;
  content: string;
  name?: string;
};
type Result = {
  path: string;
  messages: ChatMsg[];
  truncated: boolean;
  pov?: string;
};

const PARAMETERS = {
  type: "object",
  properties: {
    path: {
      type: "string",
      description: "Workspace path to a CSV file, e.g. 'conversation.csv'.",
    },
    role_col: {
      type: "string",
      description:
        "Header name of the column that identifies the speaker, e.g. 'role' or 'sender'. With exactly two distinct values this drives the left/right split. With more than two, every participant gets their own bubble color and the viewer can pick whose perspective to read from.",
    },
    content_col: {
      type: "string",
      description: "Header name of the column containing the message text.",
    },
    name_col: {
      type: "string",
      description:
        "Optional header for a display-name column (e.g. usernames). When present, participant identity is keyed by name rather than role, so multiple people sharing a role each get their own color.",
    },
    pov: {
      type: "string",
      description:
        "Initial perspective: the name (or role, if name_col is omitted) whose messages should be shown on the right as 'you'. Only meaningful with 3+ participants; the viewer can change it interactively. Omit for two-party chats — left/right then follows row order.",
    },
    max_rows: {
      type: "integer",
      description: "Maximum number of messages to render. Defaults to 500.",
    },
  },
  required: ["path", "role_col", "content_col"],
  additionalProperties: false,
} as const;

export const ShowChatTool = makeAssistantTool<Args, Result>({
  type: "frontend",
  toolName: "show_chat",
  description:
    "Render a CSV of conversation rows as chat bubbles. Handles two-party chats (left/right by role) and multi-party group chats (one color per participant, selectable point-of-view). " +
    "Use this for chatlogs, support tickets, group-messaging exports, or any conversation-shaped dataset. For arbitrary tabular data use show_table instead.",
  parameters: PARAMETERS as never,
  execute: async ({
    path,
    role_col,
    content_col,
    name_col,
    pov,
    max_rows,
  }) => {
    const limit =
      typeof max_rows === "number" && max_rows > 0 ? max_rows : 500;
    const text = ws.readFile(path);
    const parsed = parseCsv(text, limit);
    const idx = (name: string) => parsed.header.indexOf(name);
    const roleIdx = idx(role_col);
    const contentIdx = idx(content_col);
    const nameIdx = name_col ? idx(name_col) : -1;
    if (roleIdx < 0 || contentIdx < 0) {
      throw new Error(
        `show_chat: missing required columns. Header has ${JSON.stringify(parsed.header)}; need role_col='${role_col}' and content_col='${content_col}'.`,
      );
    }
    const messages: ChatMsg[] = parsed.rows.map((r) => ({
      role: r[roleIdx] ?? "",
      content: r[contentIdx] ?? "",
      name: nameIdx >= 0 ? r[nameIdx] : undefined,
    }));
    return {
      path: ws.normalizePath(path),
      messages,
      truncated: parsed.truncated,
      pov: pov && pov.length > 0 ? pov : undefined,
    };
  },
});

export const ShowChatToolUI = makeAssistantToolUI<Args, Result>({
  toolName: "show_chat",
  render: ({ args, result, isError, status }) => {
    const path = args?.path ?? "";
    const running = status.type === "running";

    return (
      <div className="my-2 rounded-lg border bg-card text-card-foreground">
        <div className="flex items-center gap-2 border-b px-3 py-2 text-xs font-medium">
          <MessagesSquare className="size-3.5 text-muted-foreground" />
          <span>show_chat</span>
          {path && (
            <span className="font-mono text-muted-foreground">{path}</span>
          )}
          {running && (
            <span className="ml-auto text-[10px] uppercase tracking-wide text-amber-500">
              loading
            </span>
          )}
        </div>
        {isError && (
          <pre className="bg-destructive/10 px-3 py-2 text-xs whitespace-pre-wrap text-destructive">
            {typeof result === "string" ? result : JSON.stringify(result)}
          </pre>
        )}
        {!isError && result && <ChatPreview result={result} />}
      </div>
    );
  },
});

// Per-participant tint for the "other side" of the chat. Keep the list
// short and high-contrast — most real conversations involve a handful of
// people, and the wrap-around on a 5th+ participant is acceptable.
const PARTICIPANT_PALETTE = [
  "bg-sky-100 text-sky-900 dark:bg-sky-900/40 dark:text-sky-50",
  "bg-emerald-100 text-emerald-900 dark:bg-emerald-900/40 dark:text-emerald-50",
  "bg-violet-100 text-violet-900 dark:bg-violet-900/40 dark:text-violet-50",
  "bg-rose-100 text-rose-900 dark:bg-rose-900/40 dark:text-rose-50",
  "bg-amber-100 text-amber-900 dark:bg-amber-900/40 dark:text-amber-50",
  "bg-fuchsia-100 text-fuchsia-900 dark:bg-fuchsia-900/40 dark:text-fuchsia-50",
];

function identityOf(m: ChatMsg): string {
  return m.name && m.name.length > 0 ? m.name : m.role;
}

function ChatPreview({ result }: { result: Result }) {
  const participants = useMemo(() => {
    const counts = new Map<string, number>();
    for (const m of result.messages) {
      const id = identityOf(m);
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    return [...counts.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([id]) => id);
  }, [result.messages]);

  // Default POV: model-supplied pov if it matches; otherwise null. With
  // exactly two participants, null falls back to "first-seen on the left"
  // (preserves the original two-party behavior).
  const initialPov =
    result.pov && participants.includes(result.pov) ? result.pov : null;
  const [pov, setPov] = useState<string | null>(initialPov);

  const colorByParticipant = useMemo(() => {
    const map = new Map<string, string>();
    let i = 0;
    for (const p of participants) {
      if (p === pov) continue;
      map.set(p, PARTICIPANT_PALETTE[i % PARTICIPANT_PALETTE.length]!);
      i++;
    }
    return map;
  }, [participants, pov]);

  const [query, setQuery] = useState("");
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return result.messages;
    return result.messages.filter(
      (m) =>
        m.content.toLowerCase().includes(q) ||
        m.role.toLowerCase().includes(q) ||
        (m.name?.toLowerCase().includes(q) ?? false),
    );
  }, [result.messages, query]);
  const hidden = result.messages.length - filtered.length;

  // Two-party fallback: when no POV is selected and there are exactly two
  // participants, mirror the legacy first-seen-left / other-right split so
  // imported user/assistant transcripts still read like a chat.
  const twoPartyLeft = participants.length === 2 ? participants[0] : null;

  return (
    <div className="flex flex-col">
      <div className="flex flex-col gap-1.5 border-b bg-muted/30 px-2 py-1.5">
        <div className="flex items-center gap-2">
          <Search className="size-3.5 text-muted-foreground" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search messages…"
            className="min-w-0 flex-1 bg-transparent text-xs outline-none placeholder:text-muted-foreground"
          />
          <span className="shrink-0 text-[10px] text-muted-foreground">
            {filtered.length} / {result.messages.length}
          </span>
        </div>
        {participants.length > 2 && (
          <div className="flex flex-wrap items-center gap-1.5">
            <Eye className="size-3.5 text-muted-foreground" />
            <span className="text-[10px] uppercase tracking-wide text-muted-foreground">
              viewing as
            </span>
            <PovChip
              label="no one"
              active={pov === null}
              onClick={() => setPov(null)}
            />
            {participants.map((p) => (
              <PovChip
                key={p}
                label={p}
                active={pov === p}
                onClick={() => setPov(p)}
              />
            ))}
          </div>
        )}
      </div>
      <div className="flex max-h-[560px] flex-col gap-2 overflow-y-auto px-3 py-3">
        {filtered.map((m, i) => {
          const id = identityOf(m);
          let isRight: boolean;
          if (pov !== null) {
            isRight = id === pov;
          } else if (twoPartyLeft !== null) {
            isRight = id !== twoPartyLeft;
          } else {
            isRight = false;
          }
          const bubbleClass = isRight
            ? "bg-primary text-primary-foreground"
            : (colorByParticipant.get(id) ?? "bg-muted text-foreground");
          return (
            <div
              key={i}
              className={cn(
                "flex max-w-[80%] flex-col gap-0.5",
                isRight ? "self-end items-end" : "self-start",
              )}
            >
              <div className="text-[10px] text-muted-foreground">
                {m.name ? `${m.name} · ${m.role}` : m.role}
              </div>
              <div
                className={cn(
                  "rounded-2xl px-3 py-1.5 text-xs whitespace-pre-wrap break-words",
                  bubbleClass,
                )}
              >
                {highlight(m.content, query)}
              </div>
            </div>
          );
        })}
      </div>
      {(result.truncated || hidden > 0) && (
        <div className="border-t px-3 py-1.5 text-[11px] text-muted-foreground">
          {hidden > 0 && (
            <span>
              filtered out {hidden} message{hidden === 1 ? "" : "s"}
            </span>
          )}
          {hidden > 0 && result.truncated && <span> · </span>}
          {result.truncated && (
            <span>
              showing first {result.messages.length} messages (truncated)
            </span>
          )}
        </div>
      )}
    </div>
  );
}

function PovChip({
  label,
  active,
  onClick,
}: {
  label: string;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "rounded-full border px-2 py-0.5 text-[10px] transition-colors",
        active
          ? "border-primary bg-primary text-primary-foreground"
          : "border-border bg-background text-muted-foreground hover:bg-muted",
      )}
    >
      {label}
    </button>
  );
}

// Wrap each case-insensitive match in a <mark> so the user can see *why* a
// bubble is in the filtered set. Splitting on the literal substring keeps
// this regex-free and safe for any query content.
function highlight(text: string, query: string) {
  const q = query.trim();
  if (!q) return text;
  const lower = text.toLowerCase();
  const needle = q.toLowerCase();
  const out: React.ReactNode[] = [];
  let i = 0;
  while (i < text.length) {
    const hit = lower.indexOf(needle, i);
    if (hit === -1) {
      out.push(text.slice(i));
      break;
    }
    if (hit > i) out.push(text.slice(i, hit));
    out.push(
      <mark
        key={hit}
        className="rounded bg-amber-300/60 text-foreground dark:bg-amber-500/40"
      >
        {text.slice(hit, hit + needle.length)}
      </mark>,
    );
    i = hit + needle.length;
  }
  return <>{out}</>;
}
