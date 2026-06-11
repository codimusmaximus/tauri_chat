import { useEffect, useMemo, useState } from "react";
import {
  AssistantRuntimeProvider,
  useLocalRuntime,
  useRemoteThreadListRuntime,
} from "@assistant-ui/react";
import {
  FolderIcon,
  NotebookPenIcon,
  Settings as SettingsIcon,
  Share2Icon,
} from "lucide-react";
import "@fontsource-variable/geist";

import { tauriChatAdapter } from "@/lib/chatAdapter";
import { useTauriThreadListAdapter } from "@/lib/threadListAdapter";
import {
  createProject,
  ensureProjectsLoaded,
  setCurrentProject,
  useCurrentProject,
  useProjects,
} from "@/lib/projects";
import * as ws from "@/lib/workspace";
import { Thread } from "@/components/assistant-ui/thread";
import { ThreadList } from "@/components/assistant-ui/thread-list";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Button } from "@/components/ui/button";
import { SettingsDialog } from "@/components/SettingsDialog";
import { RunPythonTool, RunPythonToolUI } from "@/tools/runPython";
import { ShowTableTool, ShowTableToolUI } from "@/tools/showTable";
import { ShowChatTool, ShowChatToolUI } from "@/tools/showChat";
import { ShowHtmlTool, ShowHtmlToolUI } from "@/tools/showHtml";
import { OpenInPanelTool, OpenInPanelToolUI } from "@/tools/openInPanel";
import { AgentTools } from "@/components/AgentTools";
import { RunAgentTool, RunAgentToolUI } from "@/tools/runAgent";
import { SearchSkillsTool, SearchSkillsToolUI } from "@/tools/skills";
import { FILE_TOOLS } from "@/tools/files";
import { FileBrowser } from "@/workspace/fileBrowser";
import { userOpenInPanel } from "@/workspace/host";
import { PanelToggleButton, WorkspacePanel } from "@/workspace/panel";
import { usePanelState } from "@/workspace/state";
import "./App.css";

function useSystemDarkMode() {
  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => document.documentElement.classList.toggle("dark", mq.matches);
    apply();
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, []);
}

function useRuntime() {
  const adapter = useTauriThreadListAdapter();
  return useRemoteThreadListRuntime({
    runtimeHook: () =>
      useLocalRuntime(tauriChatAdapter, {
        maxSteps: 20,
      }),
    adapter,
  });
}

function ProjectSwitcher() {
  const projects = useProjects();
  const { id } = useCurrentProject();

  const onChange = (value: string) => {
    if (value === "__new__") {
      const name = window.prompt("Project name");
      if (name?.trim()) createProject(name);
      return;
    }
    setCurrentProject(value);
  };

  return (
    <select
      value={id}
      onChange={(e) => onChange(e.target.value)}
      aria-label="Project"
      className="h-8 w-full min-w-0 rounded-md border bg-background px-2 text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      {projects.map((p) => (
        <option key={p.id} value={p.id}>
          {p.name}
        </option>
      ))}
      <option value="__new__">+ New project…</option>
    </select>
  );
}

function SidebarFiles() {
  const panel = usePanelState();
  const entry = panel.stack[panel.index];
  const [tick, setTick] = useState(0);
  useEffect(() => ws.subscribe(() => setTick((t) => t + 1)), []);
  const files = useMemo(() => ws.listFiles(), [tick]);
  const firstNote = files.find((f) => f.path.toLowerCase().endsWith(".md"));
  const worklog = files.find((f) => f.path.toLowerCase() === "/notes/worklog.md");

  return (
    <div className="flex min-h-0 max-h-[45%] shrink-0 flex-col border-t">
      <div className="flex shrink-0 items-center gap-1.5 px-3 py-2 text-xs font-medium text-muted-foreground">
        <FolderIcon className="size-3.5" />
        <span>Files</span>
        {files.length > 0 && <span className="tabular-nums">({files.length})</span>}
        <span className="flex-1" />
        {worklog && (
          <button
            type="button"
            title="Open worklog"
            onClick={() => userOpenInPanel(worklog.path)}
            className="rounded p-1 hover:bg-accent hover:text-foreground"
          >
            <NotebookPenIcon className="size-3.5" />
          </button>
        )}
        {firstNote && (
          <button
            type="button"
            title="Notes graph"
            onClick={() => userOpenInPanel(firstNote.path, { viewerId: "graph" })}
            className="rounded p-1 hover:bg-accent hover:text-foreground"
          >
            <Share2Icon className="size-3.5" />
          </button>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-hidden">
        <FileBrowser activePath={entry?.path} />
      </div>
    </div>
  );
}

/** Everything that depends on the current project. Keyed by project id in
 * App so switching projects remounts the runtime — the thread list re-lists
 * with the new project's chats and the workspace swaps folders. */
function ProjectScope() {
  const runtime = useRuntime();
  const [settingsOpen, setSettingsOpen] = useState(false);

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <RunPythonTool />
      <RunPythonToolUI />
      <ShowTableTool />
      <ShowTableToolUI />
      <ShowChatTool />
      <ShowChatToolUI />
      <ShowHtmlTool />
      <ShowHtmlToolUI />
      <OpenInPanelTool />
      <OpenInPanelToolUI />
      <SearchSkillsTool />
      <SearchSkillsToolUI />
      <RunAgentTool />
      <RunAgentToolUI />
      <AgentTools />
      {FILE_TOOLS.map((Tool, i) => (
        <Tool key={i} />
      ))}
      <TooltipProvider>
        <div className="flex h-dvh overflow-hidden bg-background text-foreground">
          <aside className="flex h-full w-[280px] shrink-0 flex-col border-r bg-card/40">
            <div className="flex shrink-0 items-center gap-2 px-3 py-3">
              <ProjectSwitcher />
              <Button
                variant="ghost"
                size="icon"
                aria-label="Settings"
                className="shrink-0"
                onClick={() => setSettingsOpen(true)}
              >
                <SettingsIcon className="size-4" />
              </Button>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
              <ThreadList />
            </div>
            <SidebarFiles />
          </aside>
          <main className="relative h-full min-w-0 flex-1 overflow-hidden">
            <Thread />
            <PanelToggleButton />
          </main>
          <WorkspacePanel />
          <SettingsDialog
            open={settingsOpen}
            onClose={() => setSettingsOpen(false)}
          />
        </div>
      </TooltipProvider>
    </AssistantRuntimeProvider>
  );
}

export default function App() {
  const { id, ready } = useCurrentProject();
  useSystemDarkMode();

  useEffect(() => {
    void ensureProjectsLoaded();
  }, []);

  if (!ready) {
    return <div className="h-dvh bg-background" />;
  }
  return <ProjectScope key={id} />;
}
