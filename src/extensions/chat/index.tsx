// Chat viewer: renders a conversation-shaped CSV as chat bubbles. Handles
// two-party chats (left/right) and multi-party group chats (one color per
// participant, selectable point-of-view). Column mapping comes from panel
// options (the model passes them via open_in_panel) with a header-name
// heuristic as fallback so "open as… Chat" works on bare CSVs too.

import { useEffect, useMemo, useState } from "react";
import { Eye, Search } from "lucide-react";

import { parseCsv } from "@/lib/csv";
import { cn } from "@/lib/utils";
import type { FileMeta, ViewerPlugin, ViewerProps } from "@/workspace/types";

const CHAT_MIME = new Set(["text/csv", "text/tab-separated-values"]);
const DEFAULT_MAX_ROWS = 500;

type ChatMsg = {
  role: string;
  content: string;
  name?: string;
};

// Common header names, tried in order, for when no explicit columns arrive.
const ROLE_HEADERS = ["role", "sender", "from", "speaker", "author", "participant"];
const CONTENT_HEADERS = ["content", "message", "text", "body", "msg"];
const NAME_HEADERS = ["name", "username", "display_name", "sender_name"];

function findHeader(header: string[], candidates: string[]): number {
  const lower = header.map((h) => h.trim().toLowerCase());
  for (const c of candidates) {
    const i = lower.indexOf(c);
    if (i >= 0) return i;
  }
  return -1;
}

function str(v: unknown): string | undefined {
  return typeof v === "string" && v.length > 0 ? v : undefined;
}

function ChatViewer({ path, options, host }: ViewerProps) {
  const [tick, setTick] = useState(0);
  useEffect(() => host.files.subscribe(() => setTick((t) => t + 1)), [host]);

  const maxRows =
    typeof options.max_rows === "number" && options.max_rows > 0
      ? options.max_rows
      : DEFAULT_MAX_ROWS;

  const parsed = useMemo(() => {
    if (!host.files.exists(path)) return null;
    try {
      return parseCsv(host.files.readText(path), maxRows);
    } catch {
      return null;
    }
  }, [host, path, maxRows, tick]);

  if (!parsed) {
    return (
      <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
        <span>
          Cannot read <code>{path}</code> as a CSV conversation.
        </span>
      </div>
    );
  }

  const idx = (name: string | undefined, fallback: string[]): number =>
    name ? parsed.header.indexOf(name) : findHeader(parsed.header, fallback);
  const roleIdx = idx(str(options.role_col), ROLE_HEADERS);
  const contentIdx = idx(str(options.content_col), CONTENT_HEADERS);
  const nameIdx = str(options.name_col)
    ? parsed.header.indexOf(str(options.name_col)!)
    : findHeader(parsed.header, NAME_HEADERS);

  if (roleIdx < 0 || contentIdx < 0) {
    return (
      <div className="flex h-full items-center justify-center px-6 text-center text-sm text-muted-foreground">
        <span>
          Can't tell which columns are the speaker and the message. Header:{" "}
          <code>{parsed.header.join(", ")}</code>. Open via{" "}
          <code>open_in_panel</code> with{" "}
          <code>{"options: { role_col, content_col }"}</code>.
        </span>
      </div>
    );
  }

  const messages: ChatMsg[] = parsed.rows.map((r) => ({
    role: r[roleIdx] ?? "",
    content: r[contentIdx] ?? "",
    name: nameIdx >= 0 ? r[nameIdx] : undefined,
  }));

  return (
    <ChatTranscript
      messages={messages}
      truncated={parsed.truncated}
      initialPov={str(options.pov)}
    />
  );
}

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

function ChatTranscript({
  messages,
  truncated,
  initialPov,
}: {
  messages: ChatMsg[];
  truncated: boolean;
  initialPov?: string;
}) {
  const participants = useMemo(() => {
    const counts = new Map<string, number>();
    for (const m of messages) {
      const id = identityOf(m);
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    return [...counts.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([id]) => id);
  }, [messages]);

  // Default POV: supplied pov if it matches; otherwise null. With exactly
  // two participants, null falls back to "first-seen on the left".
  const [pov, setPov] = useState<string | null>(
    initialPov && participants.includes(initialPov) ? initialPov : null,
  );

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
    if (!q) return messages;
    return messages.filter(
      (m) =>
        m.content.toLowerCase().includes(q) ||
        m.role.toLowerCase().includes(q) ||
        (m.name?.toLowerCase().includes(q) ?? false),
    );
  }, [messages, query]);
  const hidden = messages.length - filtered.length;

  // Two-party fallback: when no POV is selected and there are exactly two
  // participants, first-seen goes left / other right so imported
  // user/assistant transcripts still read like a chat.
  const twoPartyLeft = participants.length === 2 ? participants[0] : null;

  return (
    <div className="flex h-full flex-col">
      <div className="flex shrink-0 flex-col gap-1.5 border-b bg-muted/30 px-2 py-1.5">
        <div className="flex items-center gap-2">
          <Search className="size-3.5 text-muted-foreground" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search messages…"
            className="min-w-0 flex-1 bg-transparent text-xs outline-none placeholder:text-muted-foreground"
          />
          <span className="shrink-0 text-[10px] text-muted-foreground">
            {filtered.length} / {messages.length}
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
      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-3 py-3">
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
      {(truncated || hidden > 0) && (
        <div className="shrink-0 border-t px-3 py-1.5 text-[11px] text-muted-foreground">
          {hidden > 0 && (
            <span>
              filtered out {hidden} message{hidden === 1 ? "" : "s"}
            </span>
          )}
          {hidden > 0 && truncated && <span> · </span>}
          {truncated && (
            <span>showing first {messages.length} messages (truncated)</span>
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

export const chatViewer: ViewerPlugin = {
  id: "chat",
  displayName: "Chat",
  // Below table's 100: any CSV *can* render as chat, but table is the
  // default; the model (or the user via "open as…") opts in.
  match: (file: FileMeta) => (CHAT_MIME.has(file.mimeType) ? 60 : null),
  component: ChatViewer,
  modelHint:
    "conversation-shaped CSV as chat bubbles — chatlogs, support tickets, message exports. " +
    "Options: { role_col, content_col, name_col?, pov?, max_rows? } (header names; with name_col, identity is keyed by name so people sharing a role get distinct colors; " +
    "pov picks whose messages sit on the right — only meaningful with 3+ participants). " +
    "Columns are auto-detected from common header names when omitted, but pass them explicitly for reliable rendering.",
};

export const chatExtension = {
  id: "chat",
  viewers: [chatViewer],
};
