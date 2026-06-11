# Workspace Panel — Design

Status: **phase 1 implemented** (host, three core viewers, dual-driver focus
rules, history, file browser, projects). Phases 2–4 pending. See
[Phasing](#phasing) for the build order,
[WORKSPACE_PANEL_TESTS.md](WORKSPACE_PANEL_TESTS.md) for the acceptance
scenarios and test fixtures, and [ARCHITECTURE.md](ARCHITECTURE.md) for the
app structure this builds on.

## Problem

Today, tool output (tables, HTML, figures) renders **inline in the chat** and
scrolls away with the conversation. The workspace is only visible as a file
list in a popover. For the target use cases —

1. **Analyst** diving through a dataset (sort/filter/inspect without burning
   tokens on the model re-printing subsets),
2. **Forensics** investigating data exported from a phone/APK (many files:
   SQLite DBs, JSON, media, unknown binaries; evidence integrity matters),
3. **Database insight** work (browse tables, run queries, keep dashboards) —

the data being examined needs a persistent, interactive surface that lives
*next to* the conversation, not inside it.

## Structure — Project = chats + folder

The top-level unit is a **project** (`src/lib/projects.ts`). A project owns:

- **Chats** — the sidebar's thread list is filtered to the current project;
  new chats are assigned to it. A project switcher sits at the top of the
  sidebar.
- **One shared folder** — the workspace. Every chat in a project reads and
  writes the same files (`$APPDATA/workspace/<projectId>/` on disk). What one
  chat's `run_python` produced, another chat can analyze. Projects are
  isolated from each other; deleting a chat never deletes files.

Layout: **left sidebar** = project switcher + chats + the **Files tree**
(live view of the project folder; click a file to preview). **Right panel** =
the viewer. Per-chat state stays per chat: the Python namespace, the thinking
toggle, and the panel's view history (two chats in one project can be looking
at different files).

```
┌─ left sidebar ──────┐┌─ chat ─────────────┐┌─ right panel ────────┐
│ [Project ▾]  ⚙      ││                    ││ ◀ ▶ sales.csv  📌 ⤓ ✕│
│ ─ chats ─────────── ││   conversation     ││                      │
│  Thread A           ││   + tool cards     ││   file PREVIEW       │
│  Thread B           ││                    ││   (table/hex/html/…) │
│ ─ Files (7) ─────── ││                    ││                      │
│  ▾ forensics        ││                    ││                      │
│     msgstore.db     ││                    ││                      │
│     contacts.json   ││                    ││                      │
└─────────────────────┘└────────────────────┘└──────────────────────┘
```

## Core concept — everything is a file

The **resizable right panel** renders **workspace files**. There is no
separate "artifact store": the model produces files (it already does, via
`run_python` / `write_file`), and the panel knows how to display each kind
through pluggable **viewers**. The three launch modes:

| Mode | Viewer | File types |
|---|---|---|
| Display file | file viewer | text/code (highlighted), JSON (tree), images, SVG; **hex fallback for any binary**, with per-file SHA-256 in the header |
| Display excel/table | table viewer | `.csv` `.tsv`, `.xlsx` (sheet tabs), `.db` `.sqlite` (table list); virtualized rows, sort, filter, search, column stats |
| Custom HTML | html viewer | any `.html`, rendered in the same hardened sandbox `show_html` uses (`allow-scripts`, no same-origin, no network) |

Because artifacts are files, they persist with the project (existing
`workspaceDisk.ts` mirroring), are save-as-able, can be iterated on by the
model (`update_file`), and any file can be opened by any capable viewer (a
graph JSON still opens in the file viewer).

Chat messages get a **compact card** instead of a full inline render:

```
┌─ chat ───────────────────┐┌─ workspace panel ────────────────────────────┐
│ user: clean this export  ││ ◀ ▶  [📁 files ▾]  messages.db ▸ chats  ⤓ ✕ │
│                          ││──────────────────────────────────────────────│
│ asst: Done — 12,402 rows ││ filter [____]   cols ▾    1–50 of 12,402     │
│ ┌─ card ───────────────┐ ││ ┌──────┬──────────┬─────────────┬─────────┐ │
│ │ 📊 messages.db       │ ││ │ ts ▲ │ sender   │ message     │ app     │ │
│ │ table `chats`        │ ││ │ ...  │          │             │         │ │
│ │ 12,402 rows  [Open]  │ ││ └──────┴──────────┴─────────────┴─────────┘ │
│ └──────────────────────┘ ││ Σ selection: 38 rows  [Ask about selection]  │
└──────────────────────────┘└──────────────────────────────────────────────┘
```

## Display model — one screen, two drivers

**Both the user and the LLM change what the panel shows.** This is the
central interaction-design constraint: the panel behaves like a shared
browser tab with two hands on the wheel, so the rules must be explicit.

### Single entry point

Every way of displaying something routes through one call:

```ts
host.panel.open(path, {
  viewerId?: string,                    // override auto-detection ("hex")
  options?: Record<string, unknown>,    // {sheet: "Q3"} / {table: "chats"}
  source: "llm" | "user",
})
```

No component swaps panel state directly. This keeps history, focus rules, and
persistence in one place.

### Routing table — everything that changes the display

| Trigger | Source | Behaviour |
|---|---|---|
| LLM calls `show_table('cases.csv')` | llm | table viewer opens on the file; compact card appended to chat |
| LLM calls `show_html(...)` | llm | HTML written to a workspace path (durable artifact), html viewer opens it; card in chat |
| LLM calls `open_in_panel(path, opts)` | llm | explicit open with viewer/options |
| User clicks a chat card | user | reopens that artifact with the card's saved viewer + options |
| User clicks a `workspace:` link in chat markdown | user | panel opens the linked file |
| User clicks a link inside an HTML doc/artifact | user | sandbox bridge → host validates → panel opens (see below) |
| User clicks a file in the sidebar Files tree (or the composer's workspace popover) | user | panel opens with the highest-bidding viewer |
| User uploads a file | user | auto-opens (single-file upload only) |
| User uses back/forward in the panel header | user | navigates the history stack |

### Focus rules (who wins the screen)

- **User actions always take the screen immediately.** No exceptions.
- **LLM opens take the screen while its run is in progress** — the user asked
  for the work, seeing it appear is the point.
- **Exception:** if the user navigates the panel *during* a run, they have the
  wheel: subsequent LLM opens in that run do **not** steal focus. They land in
  history and their chat cards render normally — the user clicks when ready.
  The flag clears when the run ends.
- A **pin** button in the panel header locks the current view unconditionally
  (useful when comparing against whatever the model produces next).

### History

Per-chat navigation stack with back/forward, exactly like a browser tab.
An LLM push never loses the user's place; the user's exploration never erases
what the model showed. Entries are `{path, viewerId, options}` — cheap,
serializable, persisted (panel.json) so reopening a chat restores the panel.
The file-browser tree (visibility, folder expansion) is a separate state
slice from the history — what's *displayed* and what's *browsable* evolve
independently.

### Links

- **In chat markdown:** the model (or the user pasting) writes
  `[cleaned data](workspace:/cleaned.csv?sheet=Q3)`. The markdown renderer
  intercepts the `workspace:` scheme and routes to `panel.open` with
  `source: "user"` (a click is a user action even if the model authored the
  link). Same pattern as the existing `attachment://figure/N` references.
- **Inside HTML artifacts:** the iframe is sandboxed with no same-origin, so
  it cannot navigate the host. The sandbox helper injects a small script that
  intercepts clicks on `workspace:` hrefs and `postMessage`s
  `{type: "open", path, options}` to the parent. The host **validates the
  path against the workspace** (normalizePath, existence) before routing —
  model-authored HTML never gets to name an arbitrary target. This lets a
  generated report link to its underlying tables: *"see
  [full transactions](workspace:/transactions.csv)"*.

```mermaid
flowchart LR
  subgraph Drivers
    T1[LLM: show_table / show_html / open_in_panel]
    U1[user: chat card click]
    U2[user: workspace: link in markdown]
    U3[user: link inside HTML artifact<br/>postMessage bridge]
    U4[user: file list click / upload]
    U5[user: back / forward]
  end
  V[validate path<br/>normalizePath + exists]
  O["host.panel.open(path, {viewer, options, source})"]
  F{focus rules<br/>user wins; llm wins during run<br/>unless user took the wheel}
  H[(history stack<br/>per chat, persisted)]
  P[panel renders via<br/>highest-bidding viewer]

  T1 --> O
  U1 --> O
  U2 --> O
  U3 --> V --> O
  U4 --> O
  U5 --> H
  O --> F --> H --> P
```

## Extension architecture — host + manifest-registered extensions

The panel is a **tiny host**; every viewer — including the "core" three — is
an extension of it. Nothing is built-in: the file/table/html viewers use the
same API a future network-graph extension would, which keeps the host honest
and proves the contract.

```
src/
  workspace/                 # the HOST — small and stable, rarely touched
    panel.tsx                #   shell: header, viewer slot, resize/collapse
    registry.ts              #   pickViewer(file) — asks each extension to bid
    host.ts                  #   the ExtensionHost API handed to viewers
    state.ts                 #   per-chat panel state + browser slice
    types.ts                 #   WorkspaceExtension, ViewerProps — the contract
  extensions/
    index.ts                 # THE manifest — one import + one entry per extension
    file-viewer/             # text/code/json/image/hex
    table/                   # csv/xlsx/sqlite
    html/                    # sandboxed iframe artifacts
    network-graph/           # later: drops in without touching workspace/
```

Adding a feature = adding a folder + one line in `extensions/index.ts`.
Deleting the folder must leave the app compiling — that is the test of
non-messiness.

### The contract

```ts
export type WorkspaceExtension = {
  id: string;                              // "network-graph"
  viewers?: ViewerPlugin[];
  tools?: ToolContribution[];              // LLM tool + chat-card UI, the
                                           // existing makeAssistantTool pair
  mimeTypes?: Record<string, string>;      // ".graphml": "application/graphml+xml"
  pythonPackages?: string[];               // extra Pyodide/micropip packages
};

export type ViewerPlugin = {
  id: string;
  displayName: string;                     // shown in the "open as…" switcher
  // Bid on a file: higher score wins, null = can't open. The table viewer
  // bids high on .csv; the file viewer bids 1 on everything (hex fallback).
  match: (file: FileMeta) => number | null;
  // React.lazy — heavy deps (SheetJS, sigma.js) never touch the main bundle
  component: LazyViewerComponent;
};

export type ViewerProps = {
  path: string;
  options: Record<string, unknown>;        // includes a `v` schema version
  host: ExtensionHost;
};
```

The host API is the **only** thing viewers may import from the app:

```ts
export type ExtensionHost = {
  files: {                                 // wraps lib/workspace.ts
    read(path): Uint8Array;
    list(): FileMeta[];
    subscribe(cb): Unsub;                  // re-render when run_python rewrites the file
  };
  panel: { open(path, opts): void };       // the single entry point above
  chat: { attachContext(ctx: SelectionContext): void };  // "Ask about selection"
  sandbox: { renderHtml(html, opts): ReactNode };        // hardened iframe, shared
  python: { run(code, opts): Promise<PythonRunResult> }; // sqlite queries etc.
};
```

What the contract buys:

1. **"Ask about selection" is written once.** Table rows, graph nodes, hex
   ranges — every viewer funnels selection through `chat.attachContext`, which
   injects the selection (filter state, row sample, node ids) as context on
   the user's next message. Panel → chat, not just chat → panel.
2. **Security stays centralized.** Anything rendering model-authored content
   must go through `host.sandbox` — one iframe-hardening implementation to
   audit (it already exists in `showHtml.tsx`; it moves into the host).
3. **Tools and viewers ship together.** `show_graph` and the graph viewer
   live in one folder, versioned together, sharing one file-format definition.

### Rules that keep it clean

- **Extensions import only `workspace/types` and receive `host` as a prop.**
  Never `lib/workspace.ts` directly, never each other. Enforced mechanically:
  ESLint `no-restricted-imports` scoped to `src/extensions/**`.
- **Files are the interchange format, not props.** Extensions communicate
  through workspace files in documented shapes, never shared JS state. E.g. a
  graph is node-link JSON `{nodes: [{id, ...}], edges: [{source, target, ...}]}`
  — literally what `networkx.node_link_data(G)` emits, so `run_python` output
  plugs straight into the viewer.
- **Heavy dependencies stay behind `React.lazy`.** SheetJS, sigma.js, a hex
  component — each loads when its viewer first opens. The base bundle never
  grows as extensions accumulate.
- **Non-goal: runtime plugin loading.** No fetching third-party JS — in a
  forensics context that's a liability. "Plugin" means *compile-time folder
  with a one-line registration*. Externally-authored content already has an
  escape hatch: HTML files rendered through the sandbox.

## LLM tool surface

| Tool | Change |
|---|---|
| `show_table(path, ...)` | kept; renders a compact card in chat and opens the panel (was: full inline table capped at 200 rows) |
| `show_html(html, ...)` | kept; writes the HTML to a workspace path so it's a durable artifact, then opens it |
| `open_in_panel(path, {viewerId?, options?})` | **new**; explicit open for anything else (`{sheet: "Q3"}`, `{table: "msgs"}`, `{mode: "hex"}`) |
| `show_chat(...)` | unchanged for now; candidate for a panel viewer mode later |
| `workspace:` links in replies | new ability documented in the system prompt: the model can link any workspace file in its prose |

## Use cases revisited

1. **Analyst** — drops `sales.xlsx`; it auto-opens with sheet tabs. Model
   cleans with pandas, writes `cleaned.csv`, opens it. Analyst sorts/filters
   locally (token-free), selects an odd cluster, hits *Ask about selection* —
   the model gets exactly the slice in question. Dashboards land as
   `report.html` artifacts whose links jump back to the underlying tables.
2. **Forensics** — extraction dump lands as many files. Browse `msgstore.db`
   tables raw in the table viewer; hex-view unknown blobs; every file shows
   its SHA-256. Later: **provenance** — each derived file remembers which
   `run_python` call created it, making the chain from source evidence to
   derived table auditable.
3. **Database insight** — `.db` opens with its table list; a small SQL box in
   the sqlite viewer executes read-only queries through the already-loaded
   Pyodide `sqlite3`. The model builds summary tables; the human pokes at
   them; reports become HTML artifacts.

## Phasing

1. ✅ **Host + contract + the three core viewers as the first three
   extensions** — shipped, plus more than originally scoped: full hex viewer
   with SHA-256 (not a stub), the Project model (project = chats + shared
   folder), the sidebar Files tree, Add files / Add folder pickers (the only
   way binaries get in — the chat attachment adapter is text-only), the
   floating panel toggle, and per-chat panel persistence (panel.json).
   Open-from-card, file tree, and `workspace:` links in markdown all route
   through `panel.open`.
2. **xlsx sheets + sqlite tables** in the table viewer; `open_in_panel` tool;
   the iframe link bridge.
3. **Artifact polish:** show_html → durable files + versioning, *Ask about
   selection*, provenance metadata, SQL box.
4. ✅ **First true plugin: network graph** (`src/extensions/graph/`) —
   shipped dependency-free (own force layout, SVG render) instead of
   sigma.js. Two sources: any `.md` opened with the Graph viewer ("open
   as…", or `open_in_panel({viewer: "graph"})`) renders the whole notes
   wikilink network (ghost nodes for missing notes, click to open, hover
   highlights neighbors); `*.graph.json` files (networkx
   `node_link_data`) open in it automatically. It proved the
   architecture: one folder + one manifest line, no host changes.
   Selection→chat-context for graph nodes lands with phase 3's "Ask
   about selection".

## Decisions taken / still open

- **Decided:** xlsx parsing in the viewer uses SheetJS (instant viewing of
  uploads, no 30s Pyodide boot dependency); Pyodide remains the *compute*
  path. SQLite browsing goes through Pyodide's `sqlite3` (zero new deps).
- **Decided:** viewer `options` carry a schema version from day one; viewer
  selection is `match()` bidding, not a static mime map (multiple viewers can
  open one file — "open as…" falls out of the bid list for free).
- **Open:** do small tables (< ~20 rows) still render inline in chat, or is
  it cards-only everywhere?
- **Open:** is the SQL query box v1 or later? (Currently phase 3.)
- **Open:** auto-open on multi-file upload — open nothing, or the first file?
