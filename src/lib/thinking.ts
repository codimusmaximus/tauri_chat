// Per-thread thinking-budget override.
//
// The global default lives in Settings (`Settings.thinkingBudget`). Each thread
// can override it via the composer toggle, which calls `setThreadThinkingBudget`.
// `getThreadThinkingBudget` returns the effective budget for the current thread:
// per-thread override if set, otherwise the global default.
//
// Stored in-memory only (resets on reload). Per-thread persistence would
// require plumbing into the thread-list-adapter store; not worth it for v1.

import { useSyncExternalStore } from "react";

type Budget = number | null;

const overrides = new Map<string, Budget>();
let currentThreadId: string | null = null;
const subscribers = new Set<() => void>();

function notify() {
  for (const cb of subscribers) cb();
}

export function setCurrentThreadId(id: string | null): void {
  if (id === currentThreadId) return;
  currentThreadId = id;
  notify();
}

/** Read-only accessor used by other modules (e.g. run_python namespace
 * keying). Returns `null` when no thread is active. */
export function getCurrentThreadId(): string | null {
  return currentThreadId;
}

/** Subscribe to current-thread changes. Lets other per-thread stores
 * (e.g. the model override in models.ts) re-render on thread switch. */
export function subscribeCurrentThread(cb: () => void): () => void {
  subscribers.add(cb);
  return () => {
    subscribers.delete(cb);
  };
}

export function getThreadOverride(): Budget | undefined {
  if (!currentThreadId) return undefined;
  return overrides.get(currentThreadId);
}

export function setThreadOverride(value: Budget | undefined): void {
  if (!currentThreadId) return;
  if (value === undefined) overrides.delete(currentThreadId);
  else overrides.set(currentThreadId, value);
  notify();
}

/**
 * Resolve the effective thinking budget for the current thread:
 * per-thread override if set, otherwise the global default.
 */
export function getThreadThinkingBudget(globalDefault: Budget): Budget {
  const override = getThreadOverride();
  return override === undefined ? globalDefault : override;
}

export function useThreadOverride(): Budget | undefined {
  return useSyncExternalStore(
    (cb) => {
      subscribers.add(cb);
      return () => {
        subscribers.delete(cb);
      };
    },
    getThreadOverride,
  );
}
