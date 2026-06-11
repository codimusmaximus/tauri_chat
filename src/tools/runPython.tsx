import { useEffect, useRef, useState } from "react";
import {
  makeAssistantTool,
  makeAssistantToolUI,
  useToolArgsStatus,
} from "@assistant-ui/react";
import {
  ChevronDown,
  ChevronRight,
  Download,
  FileText,
  Loader2,
  TerminalSquare,
  Trash2,
} from "lucide-react";

import {
  runPython,
  type FileChange,
  type NamespaceVar,
  type PythonRunResult,
} from "@/lib/pyodide";
import { getCurrentThreadId } from "@/lib/thinking";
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

const DESCRIPTION = `Execute Python in a sandboxed Pyodide (browser WebAssembly) runtime. The interpreter keeps a persistent per-thread namespace, so variables/imports/defs survive across calls — don't re-import or re-load data you've already set up. Preinstalled: numpy, pandas, matplotlib (Agg backend, plt.show() not needed), scipy, scikit-learn, networkx, openpyxl, xlsxwriter, xlrd (pd.read_excel / df.to_excel work). Output: anything printed to stdout/stderr, a list of base64 PNG figures, and a namespace summary listing variables added/changed/removed by this call.`;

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
      // Per-thread namespace so vars/imports/defs persist across calls in
      // the same chat. `getCurrentThreadId()` returns null before any thread
      // is active; pyodide falls back to a default key in that case.
      const threadId = getCurrentThreadId();
      const result = await runPython(code, ctx?.abortSignal, threadId);
      console.info("[run_python] result", {
        stdoutLen: result.stdout.length,
        stderrLen: result.stderr.length,
        figures: result.figures.length,
        nsAdded: result.namespace.added.length,
        nsChanged: result.namespace.changed.length,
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
    // `args.code` is the progressively-decoded prefix while the model is
    // still streaming the tool call (see chatAdapter's toolUseInputDelta
    // handler). `propStatus.code` tells us whether the field is still
    // streaming or has finished.
    const { propStatus } = useToolArgsStatus<Args>();
    const code = args?.code ?? "";
    const streaming = propStatus.code === "streaming";
    // DIAG: remove once streaming is verified end-to-end
    console.info("[run_python render]", {
      hasCode: typeof args?.code === "string",
      codeLen: code.length,
      streaming,
      propStatus,
      status: status.type,
    });
    return (
      <RunPythonView
        code={code}
        streaming={streaming}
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
  code,
  streaming,
  result,
  isError,
  status,
}: {
  code: string;
  streaming: boolean;
  result: unknown;
  isError?: boolean;
  status: Status;
}) {
  const running = status.type === "running";
  // Auto-open the code panel the first time we see characters streaming, and
  // keep it open afterwards — otherwise the panel snaps shut the instant the
  // stream ends and the user loses what they were watching. An explicit user
  // collapse takes precedence from then on.
  const [userOverride, setUserOverride] = useState<boolean | null>(null);
  const everStreamedRef = useRef(false);
  if (code.length > 0 || streaming) everStreamedRef.current = true;
  const codeOpen = userOverride ?? everStreamedRef.current;

  return (
    <div className="my-2 rounded-lg border bg-card text-card-foreground">
      <button
        onClick={() => setUserOverride(!codeOpen)}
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
        <pre className="max-h-96 overflow-auto border-t bg-muted/30 px-3 py-2 text-xs leading-relaxed">
          <code>
            {code}
            {streaming && (
              <span className="ml-0.5 animate-pulse text-muted-foreground">
                ▍
              </span>
            )}
          </code>
        </pre>
      )}

      {running && !isError && !isRunResult(result) && (
        <div className="flex items-center gap-2 border-t px-3 py-2 text-xs text-muted-foreground">
          <Loader2 className="size-3.5 animate-spin" />
          <span>Running…</span>
        </div>
      )}
      {isError && (
        <pre className="border-t bg-destructive/10 px-3 py-2 text-xs whitespace-pre-wrap text-destructive">
          {typeof result === "string" ? result : JSON.stringify(result)}
        </pre>
      )}
      {!isError && isRunResult(result) && <RunPythonResult result={result} />}
    </div>
  );
}

function RunPythonResult({ result }: { result: PythonRunResult }) {
  const filesChanged =
    result.files &&
    (result.files.added.length > 0 ||
      result.files.modified.length > 0 ||
      result.files.removed.length > 0);
  const nsChanged =
    result.namespace &&
    (result.namespace.added.length > 0 ||
      result.namespace.changed.length > 0 ||
      result.namespace.removed.length > 0);
  const isEmpty =
    !result.stdout &&
    !result.stderr &&
    result.figures.length === 0 &&
    !filesChanged &&
    !nsChanged;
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
      {nsChanged && <NamespaceChanges ns={result.namespace} />}
    </div>
  );
}

function NamespaceChanges({ ns }: { ns: PythonRunResult["namespace"] }) {
  const [open, setOpen] = useState(false);
  const summary = [
    ns.added.length ? `${ns.added.length} added` : null,
    ns.changed.length ? `${ns.changed.length} changed` : null,
    ns.removed.length ? `${ns.removed.length} removed` : null,
  ]
    .filter(Boolean)
    .join(", ");
  return (
    <div className="border-t bg-muted/10">
      <button
        onClick={() => setOpen(!open)}
        className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs hover:bg-muted/30"
      >
        {open ? (
          <ChevronDown className="size-3.5" />
        ) : (
          <ChevronRight className="size-3.5" />
        )}
        <span className="font-medium">python env</span>
        <span className="text-muted-foreground">{summary}</span>
      </button>
      {open && (
        <div className="flex flex-col gap-1 border-t px-3 py-2">
          {ns.added.map((v) => (
            <VarLine key={`a-${v.name}`} v={v} kind="added" />
          ))}
          {ns.changed.map((v) => (
            <VarLine key={`c-${v.name}`} v={v} kind="changed" />
          ))}
          {ns.removed.map((name) => (
            <div
              key={`r-${name}`}
              className="flex items-center gap-2 text-xs text-muted-foreground"
            >
              <span className="font-mono line-through">{name}</span>
              <span className="text-[10px] uppercase tracking-wide">
                removed
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function VarLine({
  v,
  kind,
}: {
  v: NamespaceVar;
  kind: "added" | "changed";
}) {
  const detail = describeVar(v);
  return (
    <div className="flex items-center gap-2 text-xs">
      <span className="font-mono">{v.name}</span>
      <span className="text-muted-foreground">{v.type}</span>
      {detail && (
        <span className="text-muted-foreground truncate">{detail}</span>
      )}
      <span
        className={cn(
          "ml-auto text-[10px] uppercase tracking-wide",
          kind === "added" ? "text-emerald-500" : "text-amber-500",
        )}
      >
        {kind}
      </span>
    </div>
  );
}

function describeVar(v: NamespaceVar): string | null {
  const parts: string[] = [];
  if (v.shape) parts.push(`shape=${JSON.stringify(v.shape)}`);
  if (v.columns) parts.push(`cols=${JSON.stringify(v.columns)}`);
  if (v.dtype) parts.push(`dtype=${v.dtype}`);
  if (typeof v.len === "number") parts.push(`len=${v.len}`);
  return parts.length ? parts.join(" ") : null;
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
        className="h-auto max-h-[500px] max-w-full rounded-md"
      />
    </div>
  );
}
