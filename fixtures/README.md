# Test fixtures for the workspace panel

Synthetic datasets — one per target use case in
[docs/WORKSPACE_PANEL.md](../docs/WORKSPACE_PANEL.md) — used for the
acceptance scenarios in
[docs/WORKSPACE_PANEL_TESTS.md](../docs/WORKSPACE_PANEL_TESTS.md) and for
manual testing of the panel. **All data is fabricated** (seeded RNG, fixed
base timestamp 2026-05-01); names, numbers, and messages are invented.

Regenerate with `python3 fixtures/generate.py` (stdlib only; `sales.xlsx`
additionally needs openpyxl importable, e.g.
`PYTHONPATH=/tmp/pylibs python3 fixtures/generate.py` after
`pip install --target /tmp/pylibs openpyxl`). Output is deterministic, so a
clean regeneration produces no git diff for the CSV/JSON files.

To load a set into the app: workspace folder button next to the composer →
**Files** (multi-select picker) or **Folder** (recursive import, keeps the
directory structure). Files go into the current project's shared workspace
and show up in the sidebar's Files tree.

## analyst/ — dataset exploration & cleaning

| File | Contents |
|---|---|
| `sales.csv` | 603 order rows. Planted warts to find: inconsistent region casing (`North` vs `north`), empty `customer_id`s, negative quantities (returns), one total off by 100×, three exact duplicate rows. |
| `sales.xlsx` | Same orders plus `Products` and `Targets` sheets — exercises multi-sheet handling (`pd.ExcelFile`, table-viewer sheet tabs). |

## forensics/ — messaging-app export from a device

| File | Contents |
|---|---|
| `msgstore.db` | SQLite: `contacts`, `chats`, `chat_members`, `messages`. One 5-person group chat and one 1:1 chat; three messages flagged `deleted=1` (two in the 1:1 negotiation, one attachment-only in the group) — the rows an investigator needs surfaced. |
| `contacts.json` | Exported contact list; one entry has no corresponding DB contact. |
| `call_log.csv` | 40 calls (in/out/missed, durations) across the same numbers. |
| `unknown.bin` | 4 KiB of patternless bytes, no magic header — hex-viewer material. |

## database/ — SQL insight work

| File | Contents |
|---|---|
| `webshop.db` | SQLite: `customers` (200), `products` (12), `orders` (1200), `order_items`, index, and an `order_totals` view. Planted insights: ~6% of orders never shipped (`shipped_at IS NULL`), two products with zero sales (dead stock). |
