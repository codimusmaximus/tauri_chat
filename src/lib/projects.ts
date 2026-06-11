// Projects: the top-level unit of work. A project owns chats (threads) and
// one shared workspace folder. The left sidebar shows the current project's
// chats and files; switching projects swaps both.
//
// Persisted in projects.json (tauri store): the project list, the current
// selection, and the thread→project mapping. Threads created before
// projects existed belong to the default project.

import { useSyncExternalStore } from "react";

export type StoredProject = {
  id: string;
  name: string;
  createdAt: number;
  /** Project-level model override (provider/model-id); persisted. Falls back
   * to Settings.model, then the config default. */
  model?: string;
};

type Data = {
  projects: StoredProject[];
  current: string;
  threadProject: Record<string, string>;
};

export const DEFAULT_PROJECT_ID = "default";

const FALLBACK: Data = {
  projects: [{ id: DEFAULT_PROJECT_ID, name: "Default", createdAt: 0 }],
  current: DEFAULT_PROJECT_ID,
  threadProject: {},
};

let data: Data = FALLBACK;
let loaded = false;
let loadPromise: Promise<void> | null = null;
const subscribers = new Set<() => void>();

function notify() {
  for (const cb of subscribers) cb();
}

async function getStore() {
  const { LazyStore } = await import("@tauri-apps/plugin-store");
  return new LazyStore("projects.json");
}

function persist() {
  const snapshot = data;
  void (async () => {
    try {
      const s = await getStore();
      await s.set("projects", snapshot.projects);
      await s.set("current", snapshot.current);
      await s.set("threadProject", snapshot.threadProject);
      await s.save();
    } catch (err) {
      console.error("[projects] persist failed", err);
    }
  })();
}

/** Load persisted projects. Resolves once; safe to call repeatedly. */
export function ensureProjectsLoaded(): Promise<void> {
  loadPromise ??= (async () => {
    try {
      const s = await getStore();
      const [projects, current, threadProject] = await Promise.all([
        s.get<StoredProject[]>("projects"),
        s.get<string>("current"),
        s.get<Record<string, string>>("threadProject"),
      ]);
      const list = projects?.length ? projects : FALLBACK.projects;
      data = {
        projects: list,
        current: list.some((p) => p.id === current) ? current! : list[0]!.id,
        threadProject: threadProject ?? {},
      };
    } catch {
      data = FALLBACK; // not running under Tauri (tests) — in-memory only
    }
    loaded = true;
    notify();
  })();
  return loadPromise;
}

export function projectsLoaded(): boolean {
  return loaded;
}

export function listProjects(): StoredProject[] {
  return data.projects;
}

export function getCurrentProjectId(): string {
  return data.current;
}

export function getCurrentProject(): StoredProject {
  return data.projects.find((p) => p.id === data.current) ?? data.projects[0]!;
}

export function setCurrentProject(id: string): void {
  if (!data.projects.some((p) => p.id === id) || data.current === id) return;
  data = { ...data, current: id };
  persist();
  notify();
}

export function createProject(name: string): StoredProject {
  const project: StoredProject = {
    id: crypto.randomUUID(),
    name: name.trim() || "Untitled project",
    createdAt: Date.now(),
  };
  data = {
    ...data,
    projects: [...data.projects, project],
    current: project.id,
  };
  persist();
  notify();
  return project;
}

/** Persisted model for the current project; undefined = inherit defaults. */
export function getCurrentProjectModel(): string | undefined {
  return getCurrentProject().model;
}

export function setProjectModel(model: string | undefined): void {
  const id = data.current;
  data = {
    ...data,
    projects: data.projects.map((p) => (p.id === id ? { ...p, model } : p)),
  };
  persist();
  notify();
}

export function useCurrentProjectModel(): string | undefined {
  return useSyncExternalStore(
    (cb) => subscribeProjects(cb),
    () => getCurrentProjectModel(),
  );
}

export function renameProject(id: string, name: string): void {
  data = {
    ...data,
    projects: data.projects.map((p) =>
      p.id === id ? { ...p, name: name.trim() || p.name } : p,
    ),
  };
  persist();
  notify();
}

/** Project a thread belongs to; unmapped threads belong to the default
 * project (pre-project threads). */
export function projectOfThread(threadId: string): string {
  return data.threadProject[threadId] ?? DEFAULT_PROJECT_ID;
}

export function assignThread(threadId: string, projectId: string): void {
  if (data.threadProject[threadId] === projectId) return;
  data = {
    ...data,
    threadProject: { ...data.threadProject, [threadId]: projectId },
  };
  persist();
  notify();
}

export function removeThread(threadId: string): void {
  if (!(threadId in data.threadProject)) return;
  const { [threadId]: _, ...rest } = data.threadProject;
  data = { ...data, threadProject: rest };
  persist();
  notify();
}

export function subscribeProjects(cb: () => void): () => void {
  subscribers.add(cb);
  return () => {
    subscribers.delete(cb);
  };
}

export function useCurrentProject(): { id: string; name: string; ready: boolean } {
  const project = useSyncExternalStore(
    (cb) => subscribeProjects(cb),
    () => getCurrentProject(),
  );
  const ready = useSyncExternalStore(
    (cb) => subscribeProjects(cb),
    () => loaded,
  );
  return { id: project.id, name: project.name, ready };
}

export function useProjects(): StoredProject[] {
  return useSyncExternalStore(
    (cb) => subscribeProjects(cb),
    () => data.projects,
  );
}

/** Reset module state. Tests only. */
export function _resetForTests(): void {
  data = FALLBACK;
  loaded = false;
  loadPromise = null;
  subscribers.clear();
}
