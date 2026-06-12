# Workspace Panel — Test plan

Companion to [WORKSPACE_PANEL.md](WORKSPACE_PANEL.md). Defines the acceptance
scenarios the panel is built against, grounded in the synthetic datasets under
[`fixtures/`](../fixtures/README.md) (regenerate with
`python3 fixtures/generate.py`).

Two layers of testing:

- **Unit/integration (vitest, automated):** host logic — `panel.open` routing,
  focus rules, history, viewer bidding, link parsing — plus per-viewer parsing
  (CSV/xlsx/sqlite readers) against fixture bytes.
  `src/lib/__tests__/fixtures.test.ts` keeps the fixtures themselves honest in
  CI (shape, magic bytes, planted warts present).
- **Acceptance (manual, scripted below):** drive the real app per scenario.
  Each scenario lists the phase it becomes runnable in, so every phase ends
  with a concrete checklist.

## A — Analyst: diving through a dataset (`fixtures/analyst/`)

| # | Scenario | Expected | Phase |
|---|---|---|---|
| A1 | Add `sales.csv` via the workspace popover's Files picker | File lands in the project workspace and auto-opens in the table viewer; 603 rows scroll smoothly (virtualized, not capped at 200) | 1 |
| A2 | Sort by `total_nok` descending | The 100×-broken total (order 10334) tops the list; sorting is client-side, no model round-trip | 1 |
| A3 | Filter `region` column | Both `North` and `north` visible as distinct values — the casing wart is discoverable in the viewer | 1 |
| A4 | Ask the model to clean the data | Model uses `run_python` (dedup, casing fix, drop broken total), writes `cleaned.csv`, calls `open_in_panel` (table viewer) → compact card in chat, panel switches to `cleaned.csv` | 1 |
| A5 | Click the earlier `sales.csv` card while the run is over | Panel shows `sales.csv` again; ▶ forward returns to `cleaned.csv` (history works) | 1 |
| A6 | Drop `sales.xlsx` | Table viewer shows sheet tabs Orders / Products / Targets; switching tabs re-renders without reload | 2 |
| A7 | Model reads `sales.xlsx` with `pd.read_excel(..., sheet_name="Targets")` | Works in `run_python` (openpyxl present); model can join targets vs. actuals | runnable now |
| A8 | Select 38 filtered rows → *Ask about selection* | Next user message carries the filter state + row sample; model answers about exactly that slice | 3 |
| A9 | Model produces `report.html` with a `workspace:/cleaned.csv` link | Renders sandboxed in the html viewer; clicking the link opens `cleaned.csv` in the table viewer (`source: "user"`) | 3 |

## F — Forensics: phone-app export (`fixtures/forensics/`)

| # | Scenario | Expected | Phase |
|---|---|---|---|
| F1 | Drop all four files | Workspace lists them; `unknown.bin` opens in the file viewer's hex mode with size + SHA-256 in the header | 1 |
| F2 | Click `contacts.json` in the file list | JSON tree view (file viewer), not raw text | 1 |
| F3 | Open `msgstore.db` from the file list | Table viewer shows table list (contacts, chats, chat_members, messages); browsing `messages` shows the `deleted` column | 2 |
| F4 | Ask "show me the deleted messages" | Model queries via `run_python` + sqlite3, exports CSV, `open_in_panel` (chat or table viewer) renders the 3 deleted rows (the boat-sale negotiation + group attachment) | runnable now (inline), panel in 2 |
| F5 | Ask "render chat 2 as a conversation" | Model exports chat 2 to CSV → `open_in_panel` with `viewer:'chat'` left/right bubbles; multi-party group chat (chat 1) gets per-participant colors and POV switching | runnable now (inline) |
| F6 | Cross-reference `call_log.csv` against `contacts.json` | Model joins in `run_python`; flags the contact (`Verksted Brygga`) absent from the DB | runnable now |
| F7 | User navigates to hex view of `unknown.bin` mid-run | Model's subsequent `open_in_panel` does NOT steal focus; its card appears in chat; the panel stays on the hex view ("user has the wheel" rule) | 1 |
| F8 | Reopen the chat next day | Panel restores its last view; all files still present (project workspace on disk + per-chat panel state in panel.json) | 1 |

## D — Database insight (`fixtures/database/`)

| # | Scenario | Expected | Phase |
|---|---|---|---|
| D1 | Drop `webshop.db`, open it | Table list includes the `order_totals` view, not just tables | 2 |
| D2 | Ask "which products never sold?" | Model answers via SQL in `run_python` (Avalanche beacon, Ski wax kit) and surfaces a table card | runnable now |
| D3 | Ask "are any orders stuck?" | Model finds the ~6% with `shipped_at IS NULL`, presents counts by month | runnable now |
| D4 | Type a SELECT in the sqlite viewer's SQL box | Read-only query runs through Pyodide; results render in the same virtualized grid; non-SELECT statements are refused | 3 |
| D5 | Ask for a sales dashboard | Model writes `dashboard.html` (charts inline, links to underlying tables); it persists as a workspace file and reopens from history | 3 |

## Cross-cutting host scenarios (fixture-independent)

| # | Scenario | Expected | Phase |
|---|---|---|---|
| X1 | Every open path routes through `panel.open` | Asserted in unit tests: tool call, card click, file-list click, `workspace:` link, upload all converge on one function with correct `source` | 1 |
| X2 | Viewer bidding | `.csv` → table viewer wins; "open as…" menu lists file viewer too; deleting an extension folder still compiles (manual check per release) | 1 |
| X3 | `workspace:` link to a missing file | No panel change; unobtrusive error (toast/card state), never a crash | 1 |
| X4 | HTML artifact link bridge | `workspace:` clicks inside the sandboxed iframe arrive via postMessage; host validates path before opening; non-workspace schemes are ignored | 2 |
| X5 | Chat & project switch | Panel history swaps per chat; files swap per project (chats in one project share the folder; projects never leak into each other) | 1 |

## Phase exit checklists

- **Phase 1 done when:** A1–A5, F1–F2, F7–F8, X1–X3, X5 pass.
- **Phase 2 done when:** A6, F3, D1, X4 pass (+ F4 panel-side).
- **Phase 3 done when:** A8–A9, D4–D5 pass.
- **Phase 4 (network graph) acceptance:** model builds a contact graph from
  `msgstore.db` + `call_log.csv` via networkx, writes node-link JSON,
  `show_graph` renders it; selecting the group-chat cluster and asking "who
  talks outside this group?" injects the node ids as context.
