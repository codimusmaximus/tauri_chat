import { useEffect } from "react";
import { useAuiState } from "@assistant-ui/react";

import { setCurrentThreadId } from "@/lib/thinking";

/**
 * Headless component: tells the thinking store which thread is currently
 * focused so per-thread overrides can be looked up. Mount once inside the
 * Thread provider scope.
 */
export function CurrentThreadBinder() {
  const id = useAuiState((s) => s.threadListItem.id);

  useEffect(() => {
    setCurrentThreadId(id ?? null);
    return () => setCurrentThreadId(null);
  }, [id]);

  return null;
}
