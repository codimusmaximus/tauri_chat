import { useEffect } from "react";
import { useAuiState } from "@assistant-ui/react";

import {
  assignThread,
  getCurrentProjectId,
  projectOfThread,
  subscribeProjects,
} from "@/lib/projects";
import { setCurrentThreadId } from "@/lib/thinking";
import * as ws from "@/lib/workspace";

/**
 * Headless component: tells the per-thread/per-project stores what's focused.
 * Bound:
 *   - `thinking` overrides + python namespaces (per thread)
 *   - `workspace` files (per PROJECT — all chats in a project share a folder)
 *
 * Mount once inside the Thread provider scope.
 */
export function CurrentThreadBinder() {
  const id = useAuiState((s) => s.threadListItem.id);

  useEffect(() => {
    setCurrentThreadId(id ?? null);
    if (id) {
      // Adopt unmapped threads into the current project (covers threads
      // created before initialize() ran, and pre-project threads).
      if (projectOfThread(id) !== getCurrentProjectId()) {
        assignThread(id, getCurrentProjectId());
      }
    }
    // Best-effort: ignore disk failures so a broken AppData dir doesn't
    // block the UI. workspace.ts itself logs the error.
    void ws.switchThread(getCurrentProjectId());
    return () => {
      setCurrentThreadId(null);
    };
  }, [id]);

  // Project switches swap the shared folder.
  useEffect(
    () => subscribeProjects(() => void ws.switchThread(getCurrentProjectId())),
    [],
  );

  return null;
}
