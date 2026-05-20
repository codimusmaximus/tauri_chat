import { useEffect } from "react";
import { useAuiState } from "@assistant-ui/react";

import { setCurrentThreadId } from "@/lib/thinking";
import * as ws from "@/lib/workspace";

/**
 * Headless component: tells the per-thread stores which thread is currently
 * focused. Bound:
 *   - `thinking` overrides (per-thread thinking-budget toggle)
 *   - `workspace` files (each thread has its own isolated file tree)
 *
 * Mount once inside the Thread provider scope.
 */
export function CurrentThreadBinder() {
  const id = useAuiState((s) => s.threadListItem.id);

  useEffect(() => {
    setCurrentThreadId(id ?? null);
    // Best-effort: ignore disk failures so a broken AppData dir doesn't
    // block the UI. workspace.ts itself logs the error.
    void ws.switchThread(id ?? null);
    return () => {
      setCurrentThreadId(null);
    };
  }, [id]);

  return null;
}
