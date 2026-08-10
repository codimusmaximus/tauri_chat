# AI Playground (ekko)

A **Tauri 2 desktop app** for chatting with LLMs against any OpenAI-compatible
endpoint (LiteLLM, vLLM, OpenAI, Anthropic's compat layer), with persisted
threads, a **project workspace** of shared files, and an LLM with tools that
can analyse data, run Python, and produce artifacts for an interactive
side panel.

Every feature — viewers, tools, agents, prompts — is a **config-driven
extension** of a small core, opencode-style ("less core, more config").

## Features

- **Multi-thread chat** with persisted history (`tauri-plugin-store`), per
  project filtered thread list, model picker, and extended-thinking toggle.
- **Projects** — the top-level unit. A project owns its chats **plus one
  shared workspace folder** (`$APPDATA/workspace/<projectId>/` on disk). Files
  persist and are shared by every chat in the project; projects are isolated.
- **LLM tool-calling agent loop** — streaming (SSE), tool execution, and a
  `run_python` tool backed by **Pyodide (WASM)** with `numpy` / `pandas` /
  `matplotlib`. Tools are executed by the frontend adapter.
- **Workspace side panel** — a resizable panel that renders workspace files
  through pluggable, registry-driven **viewers**: tables (CSV/TSV/XLSX/SQLite),
  markdown, network graphs, media (image/video/audio/PDF), sandboxed HTML
  artifacts, and a hex/unicode file viewer with SHA-256. Files are the
  interchange format; the model links them from chat.
- **Defined agents** — markdown files (frontmatter + a body that is the system
  prompt) register as `agent_<slug>` tools. Sourced from a global library
  (`~/.config/ai-playground/agents/`) and project `/agents/`.
- **Sub-agents** — `run_agent` delegates work to cheap models for parallel,
  one-shot batch runs.
- **Config-driven** — models/providers, agent-loop limits, UI labels,
  extended-thinking budgets, and overridable system-prompt fragments all live
  in config files, not in code.

See `docs/` for detail:

- [ARCHITECTURE.md](docs/ARCHITECTURE.md) — stack, layer responsibilities, data-flow diagrams, wire format.
- [WORKSPACE_PANEL.md](docs/WORKSPACE_PANEL.md) — workspace panel design, extension contract, use cases.
- [WORKSPACE_PANEL_TESTS.md](docs/WORKSPACE_PANEL_TESTS.md) — acceptance scenarios.
- [ROADMAP.md](docs/ROADMAP.md) — direction and phasing.

## Stack

- **Frontend** — React 19, Vite 7, Tailwind 4, `@assistant-ui/react` 0.14
- **Tool sandbox** — Pyodide 0.29 (WASM, numpy/pandas/matplotlib, lazily loaded)
- **Storage** — `tauri-plugin-store` (settings + threads), files on disk
- **Backend** — Tauri 2 / Rust; `chat_stream` POSTs to the provider's
  OpenAI-compatible `/chat/completions` endpoint (one wire protocol for all
  providers) and forwards typed SSE events over a Tauri `Channel`

## Prerequisites

- [Node.js](https://nodejs.org/) + a package manager ([pnpm](https://pnpm.io/) used here)
- [Rust](https://www.rust-lang.org/) toolchain (Tauri 2 prerequisites:
  `webkit2gtk`, `rust-analyzer`, etc.)
- Access to an OpenAI-compatible LLM endpoint

## Setup

The `.env` at the repo root feeds `{env:VAR}` substitutions in the config and
is loaded by `dotenvy` in dev:

```env
LITELLM_API_BASE=https://llm-hub.example/v1/
LITELLM_API_KEY=...
```

`ai-playground.json` (gitignored; see `ai-playground.json.example`)
configures the default model, providers, limits, labels and prompts. The app
searches for it in order:

1. `$AI_PLAYGROUND_CONFIG` (explicit path)
2. `ai-playground.json` in the cwd or any ancestor (finds the repo root's in dev)
3. `$XDG_CONFIG_HOME/ai-playground/ai-playground.json` (or `~/.config/ai-playground/ai-playground.json`)

With no config file, a provider is synthesized from `LITELLM_API_BASE` /
`LITELLM_API_KEY` (and `ANTHROPIC_API_KEY`) so the `.env`-only setup works.
A minimal example:

```json
{
  "model": "litellm/<default-model>",
  "small_model": "litellm/<small-model>",
  "provider": {
    "litellm": {
      "name": "LiteLLM",
      "api": "openai",
      "options": {
        "baseURL": "{env:LITELLM_API_BASE}",
        "apiKey": "{env:LITELLM_API_KEY}"
      },
      "models": {}
    }
  }
}
```

`{env:VAR}` in option strings is replaced with the environment variable at
runtime. Settings (API key / model / system prompt) are also editable in-app.
Prompt-fragment overrides (`workspace`, `python_namespace`, `figure_refs`,
`sub_agent_contract`) are read from `prompts/<name>.md` next to the config;
agent definitions from `~/.config/ai-playground/agents/*.md` plus the current
project's `/agents/`.

## Development

```bash
pnpm install          # install frontend deps
pnpm tauri dev        # run the Tauri app (vite on :1420 + cargo)
```

Frontend-only:

```bash
pnpm dev              # vite dev server (no Tauri shell)
```

## Scripts

| Script | Description |
|---|---|
| `dev` | `vite` dev server |
| `build` | `tsc && vite build` |
| `preview` | `vite preview` |
| `test` | `vitest run` |
| `test:watch` | `vitest` (watch) |
| `tauri` | Tauri CLI passthrough |

## Tests

Unit tests live next to their sources under `src/**/__tests__/` and use
[Vitest](https://vitest.dev/):

```bash
pnpm test
```

End-to-end tests drive the **real compiled app** (real Rust commands, fs, store)
through WebDriver via [WebdriverIO](https://webdriver.io/) and the official
`@wdio/tauri-service`. It uses the **embedded** driver provider: the
`tauri-plugin-wdio-webdriver` plugin (dev/debug builds only) runs a WebDriver
server inside the app process, so no external `tauri-driver`/`WebKitWebDriver`
are needed. Test specs live in `e2e/specs/`.

```bash
pnpm test:e2e:build   # rebuild the debug binary (after UI/Rust changes)
pnpm test:e2e         # run the suite against the debug build
```

E2E coverage today: the workspace shell (composer, welcome screen, project
switcher, settings, typed input) and a **real chat** spec that sends a message
on the configured model and waits for the streamed assistant reply. The
`scripts/e2e.sh` wrapper also scrubs VS Code-snap env leaks that otherwise
break launching the native binary.

## How it works

The app is built around `@assistant-ui/react` with a custom
`ChatModelAdapter` (`src/lib/chatAdapter.ts`) that drives the agent loop:
stream a turn from the Rust `chat_stream` command, execute any requested tools
via the registered tool registry (`src/tools/`), append tool results, and
repeat until the model returns text. Tools include `run_python` (Pyodide),
`open_in_panel` (workspace display), `run_agent` (sub-agents), file tools, and
`agent_*` defined agents.

The workspace extension architecture is a tiny **host** (`src/workspace/`).
Every viewer — including the "core" table/markdown/graph/media/html/file ones —
is an extension registered in `src/extensions/index.ts`. Extensions import
only the contract in `src/workspace/types.ts` and receive state via the `host`
prop, which keeps the host stable as viewers accumulate.

## Project structure (highlights)

```
tauri_chat/
  docs/                    # architecture, roadmap, design docs
  src/
    App.tsx                # shell: sidebar, chat, panel, runtime wiring
    components/            # assistant-ui + shadcn UI, settings, tools
    extensions/            # workspace viewers (manifest in extensions/index.ts)
    lib/                   # adapter, agent defs, workspace, pyodide, storage, config
    tools/                 # LLM tools: run_python, open_in_panel, run_agent, files, skills
    workspace/             # panel host: panel, registry, host API, state, types
  src-tauri/src/
    lib.rs                 # Tauri builder, plugins, invoke_handler
    chat.rs                # chat_stream command + SSE parser + config surface
    config.rs              # ai-playground.json parsing, {env:VAR} substitution
```

## Notes & gotchas

- First `run_python` call triggers a ~30s Pyodide cold start (downloads ~10 MB
  from jsdelivr); subsequent calls reuse the same interpreter.
- The local runtime does **not** auto-execute tools; the loop runs in
  `tauriChatAdapter.run()`.
- Every `tool_use` must be followed by a `tool_result` (synthesized for
  incomplete threads so stored conversations don't 400 the next request).

## License / status

Work in progress (`0.1.0`). Built for internal/forensic analyst use cases — see
`docs/ROADMAP.md` for what's next.
