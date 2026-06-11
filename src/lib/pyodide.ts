const PYODIDE_VERSION = "0.29.4";
const PYODIDE_CDN = `https://cdn.jsdelivr.net/pyodide/v${PYODIDE_VERSION}/full/`;

const WORKSPACE_DIR = "/workspace";

type PyodideFS = {
  mkdir: (path: string) => void;
  mkdirTree: (path: string) => void;
  writeFile: (path: string, data: Uint8Array | string) => void;
  readFile: (path: string, opts?: { encoding?: "binary" | "utf8" }) => Uint8Array | string;
  readdir: (path: string) => string[];
  stat: (path: string) => { size: number; mode: number; mtime: Date };
  unlink: (path: string) => void;
  rmdir: (path: string) => void;
  isDir: (mode: number) => boolean;
  isFile: (mode: number) => boolean;
  analyzePath: (path: string) => { exists: boolean };
  chdir: (path: string) => void;
};

type PyodideAPI = {
  FS: PyodideFS;
  loadPackage: (names: string[]) => Promise<void>;
  globals: { set: (k: string, v: unknown) => void };
  runPythonAsync: (code: string) => Promise<unknown>;
};

let pyodidePromise: Promise<PyodideAPI> | null = null;

export type PyodideStatus =
  | { state: "idle" }
  | { state: "loading"; stage: string }
  | { state: "ready" }
  | { state: "error"; message: string };

const statusListeners = new Set<(s: PyodideStatus) => void>();
let currentStatus: PyodideStatus = { state: "idle" };

export function subscribePyodideStatus(
  cb: (s: PyodideStatus) => void,
): () => void {
  statusListeners.add(cb);
  cb(currentStatus);
  return () => {
    statusListeners.delete(cb);
  };
}

function setStatus(s: PyodideStatus) {
  currentStatus = s;
  for (const cb of statusListeners) cb(s);
}

export function getPyodide(): Promise<PyodideAPI> {
  if (!pyodidePromise) {
    pyodidePromise = (async () => {
      setStatus({ state: "loading", stage: "downloading Pyodide runtime…" });
      const mod = await import(/* @vite-ignore */ `${PYODIDE_CDN}pyodide.mjs`);
      const pyodide = (await mod.loadPyodide({
        indexURL: PYODIDE_CDN,
      })) as PyodideAPI;
      setStatus({
        state: "loading",
        stage:
          "loading numpy, pandas, matplotlib, scipy, scikit-learn, networkx, sqlite3…",
      });
      // sqlite3 ships as a loadable Pyodide package (C extension), not in
      // the base CPython stdlib that's auto-available — has to be requested
      // explicitly here. Same for xlrd (legacy .xls reader). micropip is
      // needed below for packages not in the Pyodide distribution.
      await pyodide.loadPackage([
        "numpy",
        "pandas",
        "matplotlib",
        "scipy",
        "scikit-learn",
        "networkx",
        "sqlite3",
        "pyyaml",
        "xlrd",
        "micropip",
      ]);
      setStatus({
        state: "loading",
        stage: "installing Excel packages (openpyxl, xlsxwriter)…",
      });
      // openpyxl / XlsxWriter aren't in the Pyodide distribution but are
      // pure-Python wheels, so micropip can pull them from PyPI. They give
      // pandas read_excel/to_excel engines for .xlsx (xlrd covers .xls).
      await pyodide.runPythonAsync(`
import micropip
await micropip.install(["openpyxl", "xlsxwriter"])
import matplotlib
matplotlib.use("Agg")
`);
      // Ensure /workspace exists and that python's cwd points at it so
      // tools using bare names (e.g. "sales.csv") just work.
      if (!pyodide.FS.analyzePath(WORKSPACE_DIR).exists) {
        pyodide.FS.mkdir(WORKSPACE_DIR);
      }
      pyodide.FS.chdir(WORKSPACE_DIR);
      setStatus({ state: "ready" });
      return pyodide;
    })().catch((err) => {
      pyodidePromise = null;
      const message = err instanceof Error ? err.message : String(err);
      setStatus({ state: "error", message });
      throw err;
    });
  }
  return pyodidePromise;
}

// Walk the MEMFS subtree rooted at /workspace and collect every file. Returns
// paths normalised to the workspace-relative form ("/uploads/x.csv"), matching
// how src/lib/workspace.ts stores them.
function readWorkspaceFromFS(FS: PyodideFS): Map<string, Uint8Array> {
  const out = new Map<string, Uint8Array>();
  const walk = (dir: string) => {
    if (!FS.analyzePath(dir).exists) return;
    for (const entry of FS.readdir(dir)) {
      if (entry === "." || entry === "..") continue;
      const abs = dir === "/" ? `/${entry}` : `${dir}/${entry}`;
      const st = FS.stat(abs);
      if (FS.isDir(st.mode)) {
        walk(abs);
      } else if (FS.isFile(st.mode)) {
        const data = FS.readFile(abs, { encoding: "binary" }) as Uint8Array;
        const wsPath = abs.startsWith(WORKSPACE_DIR)
          ? abs.slice(WORKSPACE_DIR.length) || "/"
          : abs;
        out.set(wsPath, data);
      }
    }
  };
  walk(WORKSPACE_DIR);
  return out;
}

function writeWorkspaceToFS(FS: PyodideFS, entries: Map<string, Uint8Array>) {
  // Clear existing /workspace contents (depth-first), then repopulate.
  const wipe = (dir: string) => {
    if (!FS.analyzePath(dir).exists) return;
    for (const entry of FS.readdir(dir)) {
      if (entry === "." || entry === "..") continue;
      const abs = `${dir}/${entry}`;
      const st = FS.stat(abs);
      if (FS.isDir(st.mode)) {
        wipe(abs);
        FS.rmdir(abs);
      } else {
        FS.unlink(abs);
      }
    }
  };
  wipe(WORKSPACE_DIR);
  for (const [wsPath, data] of entries) {
    const abs = `${WORKSPACE_DIR}${wsPath.startsWith("/") ? wsPath : `/${wsPath}`}`;
    const slash = abs.lastIndexOf("/");
    const parent = abs.slice(0, slash);
    if (parent && parent !== WORKSPACE_DIR) {
      FS.mkdirTree(parent);
    }
    FS.writeFile(abs, data);
  }
}

export async function syncWorkspaceFromPyodide(): Promise<Map<string, Uint8Array>> {
  const pyodide = await getPyodide();
  return readWorkspaceFromFS(pyodide.FS);
}

export async function syncWorkspaceToPyodide(
  entries: Map<string, Uint8Array>,
): Promise<void> {
  const pyodide = await getPyodide();
  writeWorkspaceToFS(pyodide.FS, entries);
}

// User code runs inside a per-thread dict held in pyodide globals
// (_NAMESPACES[thread_id]), so variables, imports, and defined functions
// persist across run_python calls within the same thread. The template
// snapshots variable ids before/after and reports added/changed/removed so
// the LLM sees the new namespace state without having to inspect manually.
//
// Helpers themselves live in pyodide.globals (not in the user dict), so they
// don't pollute the user namespace.
const RUN_TEMPLATE = `
import sys, io, ast, base64, json, traceback, types
import matplotlib.pyplot as plt

try:
    _NAMESPACES
except NameError:
    _NAMESPACES = {}

_ns = _NAMESPACES.setdefault(__thread_id__, {'__name__': '__main__'})

def _ns_snapshot(ns):
    out = {}
    for k, v in ns.items():
        if k.startswith('__'):
            continue
        if isinstance(v, types.ModuleType):
            continue
        out[k] = id(v)
    return out

def _ns_describe(v):
    t = type(v).__name__
    extras = {}
    try:
        if hasattr(v, 'shape') and hasattr(v, 'columns'):
            extras['shape'] = list(v.shape)
            extras['columns'] = list(v.columns)[:8]
        elif hasattr(v, 'shape'):
            extras['shape'] = list(v.shape)
            if hasattr(v, 'dtype'):
                extras['dtype'] = str(v.dtype)
        elif isinstance(v, (list, tuple, set, dict, str, bytes)):
            extras['len'] = len(v)
    except Exception:
        pass
    return {'type': t, **extras}

_before = _ns_snapshot(_ns)

_stdout = io.StringIO()
_stderr = io.StringIO()
_old_stdout = sys.stdout
_old_stderr = sys.stderr
sys.stdout = _stdout
sys.stderr = _stderr

try:
    _tree = ast.parse(__user_code__, mode='exec')
    _last_expr = None
    if _tree.body and isinstance(_tree.body[-1], ast.Expr):
        _last_expr = _tree.body.pop().value
    if _tree.body:
        exec(compile(ast.Module(body=_tree.body, type_ignores=[]), '<user>', 'exec'), _ns)
    if _last_expr is not None:
        _val = eval(compile(ast.Expression(body=_last_expr), '<user>', 'eval'), _ns)
        if _val is not None:
            print(repr(_val))
except Exception:
    traceback.print_exc(file=_stderr)
finally:
    sys.stdout = _old_stdout
    sys.stderr = _old_stderr

_after = _ns_snapshot(_ns)
_added = []
_changed = []
_removed = []
for k, _id in _after.items():
    if k not in _before:
        _added.append({'name': k, **_ns_describe(_ns[k])})
    elif _before[k] != _id:
        _changed.append({'name': k, **_ns_describe(_ns[k])})
for k in _before:
    if k not in _after:
        _removed.append(k)

_figures = []
for _num in plt.get_fignums():
    _fig = plt.figure(_num)
    _buf = io.BytesIO()
    _fig.savefig(_buf, format='png', bbox_inches='tight', dpi=100)
    _figures.append(base64.b64encode(_buf.getvalue()).decode('ascii'))
plt.close('all')

json.dumps({
    'stdout': _stdout.getvalue(),
    'stderr': _stderr.getvalue(),
    'figures': _figures,
    'namespace': {
        'added': _added,
        'changed': _changed,
        'removed': _removed,
    },
})
`;

const RESET_TEMPLATE = `
try:
    _NAMESPACES.pop(__thread_id__, None)
except NameError:
    pass
`;

export type FileChange = { path: string; size: number; mimeType: string };

export type NamespaceVar = {
  name: string;
  type: string;
  shape?: number[];
  columns?: string[];
  dtype?: string;
  len?: number;
};

export type PythonRunResult = {
  stdout: string;
  stderr: string;
  figures: string[];
  files: {
    added: FileChange[];
    modified: FileChange[];
    removed: string[];
  };
  namespace: {
    added: NamespaceVar[];
    changed: NamespaceVar[];
    removed: string[];
  };
};

import * as ws from "./workspace";

// Default namespace key when no thread context is set (e.g. before the first
// thread is created). Real threads use their stable id from threadListItem.id.
const DEFAULT_THREAD_NS = "__default__";

export async function resetPythonNamespace(threadId: string | null): Promise<void> {
  const pyodide = await getPyodide();
  pyodide.globals.set("__thread_id__", threadId ?? DEFAULT_THREAD_NS);
  await pyodide.runPythonAsync(RESET_TEMPLATE);
}

export async function runPython(
  code: string,
  signal?: AbortSignal,
  threadId?: string | null,
): Promise<PythonRunResult> {
  const pyodide = await getPyodide();
  if (signal?.aborted) throw new DOMException("aborted", "AbortError");

  // Snapshot the workspace, push it into Pyodide's MEMFS so `os.listdir(".")`,
  // `open("sales.csv")`, etc. see the same files the user / file tools see.
  const beforeSnap = ws.snapshot();
  await syncWorkspaceToPyodide(ws.getAll());

  pyodide.globals.set("__user_code__", code);
  pyodide.globals.set("__thread_id__", threadId ?? DEFAULT_THREAD_NS);
  const run = pyodide.runPythonAsync(RUN_TEMPLATE);

  let jsonString: string;
  if (!signal) {
    jsonString = (await run) as string;
  } else {
    const aborted = new Promise<never>((_, reject) => {
      const onAbort = () => reject(new DOMException("aborted", "AbortError"));
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener("abort", onAbort, { once: true });
    });
    jsonString = (await Promise.race([run, aborted])) as string;
  }

  // Pull MEMFS state back into the workspace, then diff against the pre-run
  // snapshot to discover what Python created or changed.
  const after = await syncWorkspaceFromPyodide();
  ws.setAll(after);
  const afterSnap = ws.snapshot();
  const diff = ws.diffSnapshot(beforeSnap, afterSnap);

  const toEntry = (path: string): FileChange => ({
    path,
    size: ws.getBytes(path)?.byteLength ?? 0,
    mimeType: ws.inferMime(path),
  });

  const parsed = JSON.parse(jsonString) as Omit<PythonRunResult, "files">;
  return {
    ...parsed,
    files: {
      added: diff.added.map(toEntry),
      modified: diff.modified.map(toEntry),
      removed: diff.removed,
    },
  };
}
