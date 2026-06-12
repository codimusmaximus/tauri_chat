# Roadmap — "less core, more config"

Direction (June 2026): evolve the app from an opinionated playground into a
small generic core where behavior lives in config files and registries,
opencode-style. Each step is independently shippable.

## Step 1 — Delete the parallel implementations

- ✅ **1a. One display tool.** `show_table` / `show_chat` / `show_html`
  collapsed into the registry-driven `open_in_panel`: viewers carry their own
  model docs (`modelHint`) and content echo (`sample`) in the `ViewerPlugin`
  contract; HTML artifacts are written with `write_file` and declare data
  dependencies via `<meta name="workspace-data">` (injected at render time).
- ⬜ **1b. One wire protocol.** Drop the bespoke Anthropic SSE path
  (`chat.rs`); every provider is an OpenAI-compatible endpoint (LiteLLM
  fronts Anthropic, and Anthropic's own API has an OpenAI-compat layer).
  One streaming parser, providers differ only by `baseURL`/`apiKey` config.

## Step 2 — Config over constants

Move out of TypeScript and into files the user can edit:

- System prompt fragments (`WORKSPACE_INSTRUCTIONS`, `NAMESPACE_INSTRUCTIONS`,
  `FIGURE_REF_INSTRUCTIONS` in `chatAdapter.ts`) → markdown files, overridable.
- Limits into `ai-playground.json` with current values as defaults:
  `MAX_TURNS`, sub-agent turn/timeout/caps, batch concurrency, thinking
  budget presets, UI labels (welcome copy, placeholders).
- Theme: `system | light | dark` setting (+ palette override later).

## Step 3 — One of each mechanism

- One agent loop parameterized by (model, toolset, limits) serving both the
  main chat and sub-agents; sub-agent toolsets declared in agent frontmatter
  (`tools:`, `max_turns:`).
- One tools manifest (mirror of `src/extensions/index.ts`) replacing the
  hardcoded JSX mounts in `App.tsx`.

## Step 4 — Open up the UI

- Composer action registry (hide/add buttons without editing `thread.tsx`).
- Generic batch-result card keyed on result shape (replaces bespoke
  `AgentCard` coupling).
- Split `WorkspaceFilesButton` (file-list shell vs. import pipeline).

## Step 5 — Workspace v2: disk as the source of truth (scalability)

Today the workspace is a `Map<string, Uint8Array>` in the webview heap;
imports, project switches, and every `run_python` call move/copy/hash every
byte (see `workspace.ts`, `workspaceDisk.ts`, `pyodide.ts`). Practical limit
is a few hundred MB. Target: a 10GB import is a file copy.

- **Imports in Rust**: `workspace_import(sources)` — streamed copy +
  streaming SHA-256 + manifest append; bytes never cross the webview.
- **Metadata-only listing**: stat walk; contents load lazily.
- **Ranged async reads**: `host.files.read(path, {offset, length})`; viewers
  read windows; small-file LRU cache keeps the current snappy feel.
  (Breaking change to the ExtensionHost contract — do in one pass.)
- **Heavy data → query, don't load**: DuckDB (container/host engine) for
  SQL over zipped CSV/parquet larger than memory; table viewer phase-2
  queries the visible window instead of parsing whole files.

### Python engines (decided June 2026)

`run_python` keeps one tool contract (stdout/stderr/figures/files-diff/
namespace summary) over a config-selected engine:

```json
"python": {
  "engine": "pyodide",            // default: zero-install, sandboxed
  "container": {                   // engine: "container" (docker/podman)
    "image": "ekko-python:latest",
    "memory": "8g",
    "network": "none"
  }
}
```

| engine | isolation | perf / memory | packages | needs |
|---|---|---|---|---|
| `pyodide` (default) | WASM sandbox | 1 core, ~2GB hard cap, MEMFS copies | Pyodide-built only | nothing |
| `container` | podman/docker, `--network=none`, bind-mounted workspace, resource caps | native, host RAM | anything (duckdb, polars) | container runtime + image |
| `host` | none (trusted local use) | native | host venv (uv-managed) | python install |

Notes:
- Container/host engines run with cwd = the on-disk workspace folder
  (`$APPDATA/workspace/<projectId>/`) — zero-copy, mmap works. Until step 5
  lands they read the best-effort disk mirror; step 5 makes that folder
  authoritative.
- Persistent per-thread namespace ports to a long-lived interpreter process
  per engine; files-diff becomes a stat walk instead of hashing every byte.
- Pyodide constraints worth remembering: wasm32 address space (no wasm64 in
  WebKitGTK), single-threaded, no duckdb/polars, CDN cold start, and it
  currently executes on the main webview thread (heavy code freezes the UI).

### Near-term guardrails (before step 5)

- Import size check with a clear "exceeds the in-memory workspace (~200MB)"
  error instead of a silent hang.
- Per-file cap on what syncs into Pyodide, noted in the tool result so the
  model knows why a file is absent.
