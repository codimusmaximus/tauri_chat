// Per-thread panel state: what the panel shows, its history, and the focus
// rules for the two drivers (user and LLM). docs/WORKSPACE_PANEL.md
// "Display model — one screen, two drivers".
//
// Every way of changing the display routes through openInPanel() — tools,
// chat cards, file-list clicks, workspace: links. Focus rules live here and
// nowhere else:
//   - user actions always take the screen;
//   - LLM opens take it while a run is active, UNLESS the user navigated
//     during this run ("user has the wheel") or pinned the view — then the
//     LLM open is dropped (its chat card remains the re-entry point).
//
// State is per thread, in-memory, with best-effort persistence of the
// current entry + history to the tauri store so reopening the app restores
// the panel (loaded lazily; failures never block the UI).

import { useSyncExternalStore } from "react";

import { getCurrentThreadId, subscribeCurrentThread } from "@/lib/thinking";
import type { OpenSource, PanelEntry } from "./types";

/** The file-browser sidebar: a separate state slice from the viewer history —
 * what's *displayed* (stack/index) and what's *browsable* (tree) evolve
 * independently. */
export type BrowserState = {
  visible: boolean;
  /** Folder path → explicitly collapsed/expanded. Folders default to open. */
  expanded: Record<string, boolean>;
};

export type PanelState = {
  /** History stack; `index` points at the visible entry. */
  stack: PanelEntry[];
  index: number;
  /** Panel visibility (a closed panel keeps its history). */
  open: boolean;
  /** Pin: nothing replaces the view except explicit user navigation. */
  pinned: boolean;
  /** Set when the user navigates while a run is active; cleared at run end. */
  userHasWheel: boolean;
  browser: BrowserState;
};

const EMPTY: PanelState = {
  stack: [],
  index: -1,
  open: false,
  pinned: false,
  userHasWheel: false,
  browser: { visible: true, expanded: {} },
};

const MAX_HISTORY = 100;

const states = new Map<string, PanelState>();
const subscribers = new Set<() => void>();
let runActive = false;
// Threads whose persisted state has been (or is being) loaded.
const hydrated = new Set<string>();

function notify() {
  for (const cb of subscribers) cb();
}

function threadKey(): string {
  return getCurrentThreadId() ?? "__default__";
}

function current(): PanelState {
  return states.get(threadKey()) ?? EMPTY;
}

function commit(next: PanelState) {
  const key = threadKey();
  states.set(key, next);
  notify();
  void persist(key, next);
}

// --- Persistence (best-effort, lazy) ---------------------------------------

type PersistedPanel = Pick<PanelState, "stack" | "index" | "open" | "browser">;

async function panelStore() {
  const { LazyStore } = await import("@tauri-apps/plugin-store");
  return new LazyStore("panel.json");
}

async function persist(key: string, s: PanelState): Promise<void> {
  try {
    const store = await panelStore();
    const data: PersistedPanel = {
      stack: s.stack,
      index: s.index,
      open: s.open,
      browser: s.browser,
    };
    await store.set(key, data);
    await store.save();
  } catch {
    // Not running under Tauri (tests) or store unavailable — in-memory only.
  }
}

/** Load persisted panel state for a thread. No-op if already hydrated or the
 * thread navigated in the meantime. Called by the panel on thread switch. */
export async function hydrateThread(threadId: string | null): Promise<void> {
  const key = threadId ?? "__default__";
  if (hydrated.has(key)) return;
  hydrated.add(key);
  try {
    const store = await panelStore();
    const data = await store.get<PersistedPanel>(key);
    if (!data || !Array.isArray(data.stack)) return;
    if (states.has(key)) return; // navigated before hydration finished
    states.set(key, {
      ...EMPTY,
      stack: data.stack.slice(0, MAX_HISTORY),
      index: Math.min(data.index, data.stack.length - 1),
      open: data.open,
      browser: data.browser ?? EMPTY.browser,
    });
    notify();
  } catch {
    // ignore — fresh panel
  }
}

// --- Mutations --------------------------------------------------------------

/**
 * The single entry point for changing what the panel displays.
 * Returns true when the entry took the screen, false when focus rules
 * dropped it (LLM open while the user has the wheel / view pinned).
 */
export function openInPanel(entry: PanelEntry, source: OpenSource): boolean {
  const s = current();

  if (source === "llm" && (s.pinned || (runActive && s.userHasWheel))) {
    return false;
  }

  // Replacing the same entry is a no-op apart from making sure the panel
  // is visible (e.g. clicking the card of the already-shown file).
  const cur = s.stack[s.index];
  const same =
    cur &&
    cur.path === entry.path &&
    cur.viewerId === entry.viewerId &&
    JSON.stringify(cur.options ?? {}) === JSON.stringify(entry.options ?? {});

  const stack = same
    ? s.stack
    : [...s.stack.slice(0, s.index + 1), entry].slice(-MAX_HISTORY);

  commit({
    ...s,
    stack,
    index: stack.length - 1,
    open: true,
    userHasWheel: source === "user" && runActive ? true : s.userHasWheel,
  });
  return true;
}

export function goBack(): void {
  const s = current();
  if (s.index <= 0) return;
  commit({
    ...s,
    index: s.index - 1,
    userHasWheel: runActive ? true : s.userHasWheel,
  });
}

export function goForward(): void {
  const s = current();
  if (s.index >= s.stack.length - 1) return;
  commit({
    ...s,
    index: s.index + 1,
    userHasWheel: runActive ? true : s.userHasWheel,
  });
}

export function setPanelOpen(open: boolean): void {
  const s = current();
  if (s.open === open) return;
  commit({ ...s, open });
}

export function setPinned(pinned: boolean): void {
  commit({ ...current(), pinned });
}

/** Switch the viewer for the current entry (the "open as…" menu). Replaces
 * in place rather than pushing history. */
export function setCurrentViewer(viewerId: string): void {
  const s = current();
  const cur = s.stack[s.index];
  if (!cur || cur.viewerId === viewerId) return;
  const stack = [...s.stack];
  stack[s.index] = { ...cur, viewerId };
  commit({ ...s, stack });
}

// --- Browser (file tree) — independent of the viewer history ---------------

export function setBrowserVisible(visible: boolean): void {
  const s = current();
  if (s.browser.visible === visible) return;
  commit({ ...s, browser: { ...s.browser, visible } });
}

/** Toggle a folder in the tree. `folderPath` like "/forensics". */
export function toggleFolder(folderPath: string): void {
  const s = current();
  const open = s.browser.expanded[folderPath] ?? true;
  commit({
    ...s,
    browser: {
      ...s.browser,
      expanded: { ...s.browser.expanded, [folderPath]: !open },
    },
  });
}

export function isFolderExpanded(folderPath: string): boolean {
  return current().browser.expanded[folderPath] ?? true;
}

/** Called by the chat adapter at run start/end. Ending a run returns the
 * wheel — the next run's LLM opens may take the screen again. */
export function setRunActive(active: boolean): void {
  runActive = active;
  const key = threadKey();
  const s = states.get(key);
  if (s?.userHasWheel) {
    states.set(key, { ...s, userHasWheel: false });
    notify();
  }
}

// --- Reads ------------------------------------------------------------------

export function getPanelState(): PanelState {
  return current();
}

export function usePanelState(): PanelState {
  return useSyncExternalStore(
    (cb) => {
      subscribers.add(cb);
      const unsubThread = subscribeCurrentThread(cb);
      return () => {
        subscribers.delete(cb);
        unsubThread();
      };
    },
    current,
  );
}

/** Reset module state. Tests only. */
export function _resetForTests(): void {
  states.clear();
  hydrated.clear();
  subscribers.clear();
  runActive = false;
}
