const PYODIDE_VERSION = "0.29.4";
const PYODIDE_CDN = `https://cdn.jsdelivr.net/pyodide/v${PYODIDE_VERSION}/full/`;

type PyodideAPI = {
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
      setStatus({ state: "loading", stage: "loading numpy, pandas, matplotlib…" });
      await pyodide.loadPackage(["numpy", "pandas", "matplotlib"]);
      await pyodide.runPythonAsync(`
import matplotlib
matplotlib.use("Agg")
`);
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

const RUN_TEMPLATE = `
import sys, io, ast, base64, json, traceback
import matplotlib.pyplot as plt

_stdout = io.StringIO()
_stderr = io.StringIO()
_old_stdout = sys.stdout
_old_stderr = sys.stderr
sys.stdout = _stdout
sys.stderr = _stderr

_globals = {'__name__': '__main__'}

try:
    _tree = ast.parse(__user_code__, mode='exec')
    _last_expr = None
    if _tree.body and isinstance(_tree.body[-1], ast.Expr):
        _last_expr = _tree.body.pop().value
    if _tree.body:
        exec(compile(ast.Module(body=_tree.body, type_ignores=[]), '<user>', 'exec'), _globals)
    if _last_expr is not None:
        _val = eval(compile(ast.Expression(body=_last_expr), '<user>', 'eval'), _globals)
        if _val is not None:
            print(repr(_val))
except Exception:
    traceback.print_exc(file=_stderr)
finally:
    sys.stdout = _old_stdout
    sys.stderr = _old_stderr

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
})
`;

export type PythonRunResult = {
  stdout: string;
  stderr: string;
  figures: string[];
};

export async function runPython(
  code: string,
  signal?: AbortSignal,
): Promise<PythonRunResult> {
  const pyodide = await getPyodide();
  if (signal?.aborted) throw new DOMException("aborted", "AbortError");
  pyodide.globals.set("__user_code__", code);

  // Pyodide can't be preemptively interrupted from JS without SharedArrayBuffer
  // interrupt-buffer setup, so we race the run against the abort signal. The
  // Python code keeps running in the background but its result is ignored.
  const run = pyodide.runPythonAsync(RUN_TEMPLATE);
  if (!signal) {
    const jsonString = (await run) as string;
    return JSON.parse(jsonString) as PythonRunResult;
  }

  const aborted = new Promise<never>((_, reject) => {
    const onAbort = () =>
      reject(new DOMException("aborted", "AbortError"));
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener("abort", onAbort, { once: true });
  });

  const jsonString = (await Promise.race([run, aborted])) as string;
  return JSON.parse(jsonString) as PythonRunResult;
}
