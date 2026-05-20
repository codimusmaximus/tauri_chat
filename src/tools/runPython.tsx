import { useEffect, useState } from "react";
import {
  makeAssistantTool,
  makeAssistantToolUI,
} from "@assistant-ui/react";
import {
  ChevronDown,
  ChevronRight,
  Download,
  FileText,
  TerminalSquare,
  Trash2,
} from "lucide-react";

import { runPython, type FileChange, type PythonRunResult } from "@/lib/pyodide";
import * as ws from "@/lib/workspace";
import { cn } from "@/lib/utils";

type Args = { code: string };

const PARAMETERS = {
  type: "object",
  properties: {
    code: {
      type: "string",
      description:
        "Python source to execute. Numpy, pandas, and matplotlib are preinstalled. To return data to the assistant, print it. Plots created via matplotlib are captured automatically.",
    },
  },
  required: ["code"],
  additionalProperties: false,
} as const;

const DESCRIPTION = `Execute Python in a sandboxed Pyodide (browser WebAssembly) runtime. Each call is isolated. Preinstalled: numpy, pandas, matplotlib (Agg backend, plt.show() not needed). Output: anything printed to stdout/stderr plus a list of base64 PNG figures. Use this to analyze user-provided CSV/text data and to make plots.`;

export const RunPythonTool = makeAssistantTool<Args, PythonRunResult>({
  type: "frontend",
  toolName: "run_python",
  description: DESCRIPTION,
  parameters: PARAMETERS as never,
  execute: async (args, ctx) => {
    const code = (args as Partial<Args> | undefined)?.code;
    if (typeof code !== "string" || code.length === 0) {
      throw new Error(
        'run_python requires a non-empty "code" string argument. ' +
          "Re-call the tool with { code: \"...your python...\" }.",
      );
    }
    console.info("[run_python] execute, code len=", code.length);
    try {
      const result = await runPython(code, ctx?.abortSignal);
      console.info("[run_python] result", {
        stdoutLen: result.stdout.length,
        stderrLen: result.stderr.length,
        figures: result.figures.length,
      });
      return result;
    } catch (err) {
      if ((err as { name?: string })?.name === "AbortError") {
        console.info("[run_python] aborted");
      } else {
        console.error("[run_python] failed", err);
      }
      throw err;
    }
  },
});

export const RunPythonToolUI = makeAssistantToolUI<Args, PythonRunResult>({
  toolName: "run_python",
  render: ({ args, result, isError, status }) => {
    return (
      <RunPythonView
        args={args}
        result={result}
        isError={isError}
        status={status}
      />
    );
  },
});

type Status = { type: string; reason?: string };

function isRunResult(value: unknown): value is PythonRunResult {
  return (
    !!value &&
    typeof value === "object" &&
    "stdout" in value &&
    "stderr" in value &&
    "figures" in value &&
    Array.isArray((value as PythonRunResult).figures)
  );
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function RunPythonView({
  args,
  result,
  isError,
  status,
}: {
  args: Args;
  result: unknown;
  isError?: boolean;
  status: Status;
}) {
  const [codeOpen, setCodeOpen] = useState(false);
  const running = status.type === "running";

  return (
    <div className="my-2 rounded-lg border bg-card text-card-foreground">
      <button
        onClick={() => setCodeOpen((v) => !v)}
        className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs font-medium hover:bg-muted/50"
      >
        {codeOpen ? (
          <ChevronDown className="size-3.5" />
        ) : (
          <ChevronRight className="size-3.5" />
        )}
        <TerminalSquare className="size-3.5 text-muted-foreground" />
        <span>run_python</span>
        <span
          className={cn(
            "ml-auto text-[10px] uppercase tracking-wide",
            running ? "text-amber-500" : "text-muted-foreground",
          )}
        >
          {running ? "running" : status.type}
        </span>
      </button>

      {codeOpen && (
        <pre className="overflow-x-auto border-t bg-muted/30 px-3 py-2 text-xs leading-relaxed">
          <code>{args.code}</code>
        </pre>
      )}

      <RunPythonStatus status={status} />
      {isError && (
        <pre className="border-t bg-destructive/10 px-3 py-2 text-xs whitespace-pre-wrap text-destructive">
          {typeof result === "string" ? result : JSON.stringify(result)}
        </pre>
      )}
      {!isError && isRunResult(result) && <RunPythonResult result={result} />}
    </div>
  );
}

function RunPythonStatus({ status }: { status: Status }) {
  const reason =
    "reason" in status && typeof status.reason === "string"
      ? ` (${status.reason})`
      : "";
  return (
    <div className="border-t px-3 py-1.5 text-[11px] text-muted-foreground">
      status: {status.type}
      {reason}
    </div>
  );
}

function RunPythonResult({ result }: { result: PythonRunResult }) {
  const filesChanged =
    result.files &&
    (result.files.added.length > 0 ||
      result.files.modified.length > 0 ||
      result.files.removed.length > 0);
  const isEmpty =
    !result.stdout &&
    !result.stderr &&
    result.figures.length === 0 &&
    !filesChanged;
  return (
    <div className="border-t">
      {isEmpty && (
        <div className="px-3 py-2 text-xs italic text-muted-foreground">
          (no output)
        </div>
      )}
      {result.stdout && (
        <pre className="max-h-64 overflow-auto border-b bg-muted/20 px-3 py-2 text-xs whitespace-pre-wrap">
          {result.stdout}
        </pre>
      )}
      {result.stderr && (
        <pre className="max-h-64 overflow-auto border-b bg-destructive/10 px-3 py-2 text-xs whitespace-pre-wrap text-destructive">
          {result.stderr}
        </pre>
      )}
      {result.figures.map((b64, i) => (
        <Figure key={i} b64={b64} index={i} />
      ))}
      {filesChanged && <FileChanges files={result.files} />}
    </div>
  );
}

function FileChanges({ files }: { files: PythonRunResult["files"] }) {
  return (
    <div className="flex flex-col gap-1.5 border-t bg-muted/10 px-3 py-2">
      {files.added.map((f) => (
        <FileCard key={`a-${f.path}`} file={f} kind="added" />
      ))}
      {files.modified.map((f) => (
        <FileCard key={`m-${f.path}`} file={f} kind="modified" />
      ))}
      {files.removed.map((p) => (
        <div
          key={`r-${p}`}
          className="flex items-center gap-2 text-xs text-muted-foreground"
        >
          <Trash2 className="size-3.5" />
          <span className="line-through">{p}</span>
          <span className="text-[10px] uppercase tracking-wide">removed</span>
        </div>
      ))}
    </div>
  );
}

function FileCard({
  file,
  kind,
}: {
  file: FileChange;
  kind: "added" | "modified";
}) {
  const onDownload = async () => {
    try {
      await ws.saveFileAs(file.path);
    } catch (err) {
      console.error("[download] failed", err);
    }
  };
  return (
    <div className="flex items-center gap-2 rounded-md border bg-background px-2 py-1.5 text-xs">
      <FileText className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="font-mono truncate">{file.path}</span>
      <span className="text-[10px] uppercase tracking-wide text-muted-foreground">
        {kind}
      </span>
      <span className="ml-auto shrink-0 text-muted-foreground">
        {formatBytes(file.size)}
      </span>
      <button
        type="button"
        onClick={onDownload}
        aria-label={`Download ${file.path}`}
        className="rounded p-1 hover:bg-muted"
      >
        <Download className="size-3.5" />
      </button>
    </div>
  );
}

function Figure({ b64, index }: { b64: string; index: number }) {
  const [src, setSrc] = useState<string>();
  useEffect(() => {
    setSrc(`data:image/png;base64,${b64}`);
  }, [b64]);
  return (
    <div className="border-b last:border-b-0 px-3 py-2">
      <img
        src={src}
        alt={`Figure ${index + 1}`}
        className="max-h-[500px] w-auto rounded-md"
      />
    </div>
  );
}
