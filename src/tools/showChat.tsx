import { useMemo, useState } from "react";
import {
  makeAssistantTool,
  makeAssistantToolUI,
} from "@assistant-ui/react";
import { MessagesSquare, Search } from "lucide-react";

import { parseCsv } from "@/lib/csv";
import { cn } from "@/lib/utils";
import * as ws from "@/lib/workspace";

type Args = {
  path: string;
  role_col: string;
  content_col: string;
  name_col?: string;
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
        "Header name of the column that identifies the speaker / side, e.g. 'role' with values like 'user' / 'assistant'. The first distinct value seen renders on the left; everything else renders on the right.",
    },
    content_col: {
      type: "string",
      description: "Header name of the column containing the message text.",
    },
    name_col: {
      type: "string",
      description:
        "Optional header name of a column to show as the bubble's display name (e.g. a sender's username).",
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
    "Render a CSV of conversation rows as chat bubbles. Each row becomes one message; the `role_col` value decides which side of the chat the bubble sits on. " +
    "Use this when the user wants to view a conversation-shaped dataset (chatlogs, support tickets, messaging exports). For arbitrary tabular data use show_table instead.",
  parameters: PARAMETERS as never,
  execute: async ({ path, role_col, content_col, name_col, max_rows }) => {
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

function ChatPreview({ result }: { result: Result }) {
  // Pick the first role we see as the "left" side; anything else goes right.
  // This handles two-party chats (user/assistant, customer/agent) without
  // hard-coding role names.
  const leftRole = result.messages[0]?.role ?? "";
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

  return (
    <div className="flex flex-col">
      <div className="flex items-center gap-2 border-b bg-muted/30 px-2 py-1.5">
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
      <div className="flex max-h-[560px] flex-col gap-2 overflow-y-auto px-3 py-3">
        {filtered.map((m, i) => {
          const isLeft = m.role === leftRole;
          return (
            <div
              key={i}
              className={cn(
                "flex max-w-[80%] flex-col gap-0.5",
                isLeft ? "self-start" : "self-end items-end",
              )}
            >
              <div className="text-[10px] text-muted-foreground">
                {m.name ? `${m.name} · ${m.role}` : m.role}
              </div>
              <div
                className={cn(
                  "rounded-2xl px-3 py-1.5 text-xs whitespace-pre-wrap break-words",
                  isLeft
                    ? "bg-muted text-foreground"
                    : "bg-primary text-primary-foreground",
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
