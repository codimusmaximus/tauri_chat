import { LazyStore } from "@tauri-apps/plugin-store";
import type { ExportedMessageRepositoryItem } from "@assistant-ui/react";

import { deleteThreadWorkspace } from "./workspaceDisk";

const store = new LazyStore("threads.json");

const KEY_THREADS = "threads";
const messagesKey = (threadId: string) => `messages:${threadId}`;
const headKey = (threadId: string) => `head:${threadId}`;

export type StoredThread = {
  id: string;
  title?: string;
  status: "regular" | "archived";
  createdAt: number;
  updatedAt: number;
};

export async function listThreads(): Promise<StoredThread[]> {
  return (await store.get<StoredThread[]>(KEY_THREADS)) ?? [];
}

export async function getThread(id: string): Promise<StoredThread | undefined> {
  const threads = await listThreads();
  return threads.find((t) => t.id === id);
}

export async function upsertThread(t: StoredThread): Promise<void> {
  const threads = await listThreads();
  const i = threads.findIndex((x) => x.id === t.id);
  if (i >= 0) threads[i] = t;
  else threads.unshift(t);
  await store.set(KEY_THREADS, threads);
  await store.save();
}

export async function renameThread(id: string, title: string): Promise<void> {
  const t = await getThread(id);
  if (!t) return;
  await upsertThread({ ...t, title, updatedAt: Date.now() });
}

export async function setArchived(id: string, archived: boolean): Promise<void> {
  const t = await getThread(id);
  if (!t) return;
  await upsertThread({
    ...t,
    status: archived ? "archived" : "regular",
    updatedAt: Date.now(),
  });
}

export async function deleteThread(id: string): Promise<void> {
  const threads = (await listThreads()).filter((t) => t.id !== id);
  await store.set(KEY_THREADS, threads);
  await store.delete(messagesKey(id));
  await store.delete(headKey(id));
  await store.save();
  // Workspaces are project-scoped now, so this only cleans up legacy
  // per-thread dirs ($APPDATA/workspace/<threadId>/) from before projects.
  // Project folders use project ids and are never hit by a thread delete.
  await deleteThreadWorkspace(id);
}

export type LoadedMessages = {
  messages: ExportedMessageRepositoryItem[];
  headId?: string | null;
};

export async function loadMessages(threadId: string): Promise<LoadedMessages> {
  const [messages, headId] = await Promise.all([
    store.get<ExportedMessageRepositoryItem[]>(messagesKey(threadId)),
    store.get<string | null>(headKey(threadId)),
  ]);
  return { messages: messages ?? [], headId: headId ?? null };
}

export async function appendMessage(
  threadId: string,
  item: ExportedMessageRepositoryItem,
): Promise<void> {
  const { messages } = await loadMessages(threadId);
  const i = messages.findIndex((m) => m.message.id === item.message.id);
  if (i >= 0) messages[i] = item;
  else messages.push(item);
  await Promise.all([
    store.set(messagesKey(threadId), messages),
    store.set(headKey(threadId), item.message.id),
  ]);
  await store.save();
}
