import { useCallback, useMemo, useRef, type FC, type PropsWithChildren } from "react";
import {
  RuntimeAdapterProvider,
  useAui,
  type RemoteThreadListAdapter,
  type ThreadHistoryAdapter,
  type ExportedMessageRepositoryItem,
  type AttachmentAdapter,
} from "@assistant-ui/react";
import { createAssistantStream } from "assistant-stream";

import {
  appendMessage,
  deleteThread,
  getThread,
  listThreads,
  loadMessages,
  renameThread,
  setArchived,
  upsertThread,
  type StoredThread,
} from "./storage";
import {
  assignThread,
  ensureProjectsLoaded,
  getCurrentProjectId,
  projectOfThread,
  removeThread,
} from "./projects";
import { TextFileAttachmentAdapter } from "./attachments";

function deriveTitle(message: ExportedMessageRepositoryItem["message"]): string {
  const text = message.content
    .map((part) => (part.type === "text" ? part.text : ""))
    .join(" ")
    .trim();
  if (!text) return "New thread";
  const collapsed = text.replace(/\s+/g, " ");
  return collapsed.length > 60 ? `${collapsed.slice(0, 57)}…` : collapsed;
}

function makeHistoryAdapter(threadId: string): ThreadHistoryAdapter {
  return {
    async load() {
      const { messages, headId } = await loadMessages(threadId);
      return { messages, headId };
    },
    async append(item) {
      await appendMessage(threadId, item);
      const existing = await getThread(threadId);
      if (existing && !existing.title && item.message.role === "user") {
        await renameThread(threadId, deriveTitle(item.message));
      } else if (existing) {
        await upsertThread({ ...existing, updatedAt: Date.now() });
      }
    },
  };
}

export function useTauriThreadListAdapter(): RemoteThreadListAdapter {
  const attachmentsRef = useRef<AttachmentAdapter>(new TextFileAttachmentAdapter());

  const unstable_Provider = useCallback<FC<PropsWithChildren>>(
    function Provider({ children }) {
      const aui = useAui();
      // biome-ignore lint/correctness/useHookAtTopLevel: intentional nested hook usage
      const history = useMemo<ThreadHistoryAdapter>(
        () => ({
          async load() {
            const remoteId = aui.threadListItem().getState().remoteId;
            if (!remoteId) return { messages: [] };
            const { messages, headId } = await loadMessages(remoteId);
            return { messages, headId };
          },
          async append(item) {
            const { remoteId } = await aui.threadListItem().initialize();
            await makeHistoryAdapter(remoteId).append(item);
          },
        }),
        [aui],
      );

      // biome-ignore lint/correctness/useHookAtTopLevel: intentional nested hook usage
      const adapters = useMemo(
        () => ({ history, attachments: attachmentsRef.current }),
        [history],
      );

      return (
        <RuntimeAdapterProvider adapters={adapters}>
          {children}
        </RuntimeAdapterProvider>
      );
    },
    [],
  );

  return useMemo<RemoteThreadListAdapter>(
    () => ({
      async list() {
        // Chats are grouped by project: only the current project's threads
        // show in the sidebar. The runtime remounts on project switch (see
        // App.tsx), which re-runs this list.
        await ensureProjectsLoaded();
        const project = getCurrentProjectId();
        const threads = await listThreads();
        return {
          threads: threads
            .filter((t) => projectOfThread(t.id) === project)
            .map((t) => ({
              status: t.status,
              remoteId: t.id,
              title: t.title,
            })),
        };
      },

      async initialize(threadId: string) {
        const existing = await getThread(threadId);
        if (!existing) {
          const now = Date.now();
          const t: StoredThread = {
            id: threadId,
            status: "regular",
            createdAt: now,
            updatedAt: now,
          };
          await upsertThread(t);
        }
        assignThread(threadId, getCurrentProjectId());
        return { remoteId: threadId, externalId: undefined };
      },

      async fetch(threadId: string) {
        const t = await getThread(threadId);
        if (!t) throw new Error(`Thread ${threadId} not found`);
        return { status: t.status, remoteId: t.id, title: t.title };
      },

      async rename(threadId, newTitle) {
        await renameThread(threadId, newTitle);
      },
      async archive(threadId) {
        await setArchived(threadId, true);
      },
      async unarchive(threadId) {
        await setArchived(threadId, false);
      },
      async delete(threadId) {
        await deleteThread(threadId);
        removeThread(threadId);
      },

      async generateTitle(_threadId, messages) {
        const firstUser = messages.find((m) => m.role === "user");
        const title = firstUser ? deriveTitle(firstUser) : "New thread";
        return createAssistantStream((controller) => {
          controller.appendText(title);
        });
      },

      unstable_Provider,
    }),
    [unstable_Provider],
  );
}
