import { useEffect, useState } from "react";
import {
  AssistantRuntimeProvider,
  useLocalRuntime,
  useRemoteThreadListRuntime,
} from "@assistant-ui/react";
import { Settings as SettingsIcon } from "lucide-react";
import "@fontsource-variable/geist";

import { tauriChatAdapter } from "@/lib/chatAdapter";
import { useTauriThreadListAdapter } from "@/lib/threadListAdapter";
import { Thread } from "@/components/assistant-ui/thread";
import { ThreadList } from "@/components/assistant-ui/thread-list";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Button } from "@/components/ui/button";
import { SettingsDialog } from "@/components/SettingsDialog";
import { RunPythonTool, RunPythonToolUI } from "@/tools/runPython";
import { FILE_TOOLS } from "@/tools/files";
import * as ws from "@/lib/workspace";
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

function useWorkspaceInit(): boolean {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let cancelled = false;
    ws.init()
      .catch((err) => {
        // Disk init failed — proceed with an empty in-memory workspace rather
        // than blocking the whole app. Subsequent mutations will still try to
        // mirror to disk (and likely fail the same way), which is logged but
        // non-fatal.
        console.error("[workspace] init failed", err);
      })
      .finally(() => {
        if (!cancelled) setReady(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);
  return ready;
}

export default function App() {
  const runtime = useRuntime();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const wsReady = useWorkspaceInit();
  useSystemDarkMode();

  if (!wsReady) {
    return (
      <div className="flex h-dvh items-center justify-center bg-background text-sm text-muted-foreground">
        Loading workspace…
      </div>
    );
  }

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <RunPythonTool />
      <RunPythonToolUI />
      {FILE_TOOLS.map((Tool, i) => (
        <Tool key={i} />
      ))}
      <TooltipProvider>
        <div className="flex h-dvh overflow-hidden bg-background text-foreground">
          <aside className="flex h-full w-[260px] shrink-0 flex-col border-r bg-card/40">
            <div className="flex shrink-0 items-center justify-between px-3 py-3">
              <span className="text-sm font-semibold tracking-tight">
                AI Playground
              </span>
              <Button
                variant="ghost"
                size="icon"
                aria-label="Settings"
                onClick={() => setSettingsOpen(true)}
              >
                <SettingsIcon className="size-4" />
              </Button>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
              <ThreadList />
            </div>
          </aside>
          <main className="relative h-full min-w-0 flex-1 overflow-hidden">
            <Thread />
          </main>
          <SettingsDialog
            open={settingsOpen}
            onClose={() => setSettingsOpen(false)}
          />
        </div>
      </TooltipProvider>
    </AssistantRuntimeProvider>
  );
}
