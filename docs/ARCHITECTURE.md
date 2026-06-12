# AI Playground — Architecture

Tauri desktop app for chatting with LLMs (any OpenAI-compatible endpoint; providers configured in `ai-playground.json`), with persisted threads, text/code file attachments, and a Pyodide-backed `run_python` tool that the model can call to analyse uploaded data and produce matplotlib plots.

> The workspace panel (phase 1) and the Project model (project = chats + shared folder) are implemented — see [WORKSPACE_PANEL.md](WORKSPACE_PANEL.md) for the design (viewers, dual user/LLM display control, extension architecture, projects) and [WORKSPACE_PANEL_TESTS.md](WORKSPACE_PANEL_TESTS.md) for acceptance scenarios. Note: this doc's diagrams predate the panel; the workspace is now project-scoped, not thread-scoped.

## Stack

- **Frontend** — React 19 + Vite 7 + Tailwind 4 + assistant-ui (`@assistant-ui/react` 0.14, scaffolded via `npx assistant-ui init` / `add thread thread-list`)
- **Tool sandbox** — Pyodide 0.29.4 (CDN-loaded WASM, numpy/pandas/matplotlib)
- **Storage** — `tauri-plugin-store` (settings + threads as JSON in app data dir)
- **Backend** — Tauri 2 / Rust; the `chat_stream` command POSTs to the configured provider's OpenAI-compatible `/chat/completions` endpoint (one wire protocol for all providers — LiteLLM, vLLM, OpenAI, Anthropic's compat layer) and forwards SSE events to the webview through a typed Tauri `Channel<StreamEvent>`

## Layer responsibilities

| Layer | Owns |
|---|---|
| `Thread` (scaffolded) | UI: messages, composer, attachments dropzone. Renders a custom tool card if one is registered by `useAssistantToolUI`, else falls back to `ToolFallback`. |
| `useRemoteThreadListRuntime` | Per-thread isolation, sidebar; delegates to an inner `useLocalRuntime`. Loads/saves threads + messages via `RemoteThreadListAdapter` (see `useTauriThreadListAdapter`). |
| `useLocalRuntime({ maxSteps: 20 })` | Owns the current thread's message repository. Iterates the adapter generator, updates the assistant message, persists via the `history` adapter when status transitions to complete/incomplete. **Does NOT auto-execute tools.** |
| `tauriChatAdapter` | Drives the agent loop: stream one turn, execute tools via `context.tools[name].execute`, append assistant+tool_result blocks, repeat until model returns text only. |
| `chat_stream` (Rust) | One HTTPS POST per turn (`reqwest` + `rustls`), parses the chat-completions SSE stream (openai.rs), emits typed events back over a Tauri `Channel`. Stateless across turns. |
| `RunPythonTool` / `RunPythonToolUI` | Registers a frontend tool + its card UI with the runtime model context. `execute` lazy-loads Pyodide and runs the IPython-style template. |
| `TextFileAttachmentAdapter` | Accepts text/code files, inlines content as a text part wrapped in `<attachment name="…">…</attachment>`. |

## Diagram 1 — Component / data-flow map

```mermaid
flowchart LR
  subgraph Webview [Tauri Webview / React]
    UI[Thread UI<br/>scaffolded assistant-ui]
    ART[AssistantRuntimeProvider]
    RTLR[useRemoteThreadListRuntime<br/>multi-thread shell]
    LR[useLocalRuntime<br/>maxSteps: 20]
    ADP[tauriChatAdapter<br/>ChatModelAdapter]
    TOOL[RunPythonTool<br/>frontend tool]
    TOOLUI[RunPythonToolUI<br/>custom tool render]
    PYO[Pyodide WASM<br/>numpy / pandas / matplotlib]
    STORE[(tauri-plugin-store<br/>threads.json + settings.json)]
    ATT[TextFileAttachmentAdapter]
  end

  subgraph Rust [src-tauri Rust]
    CMD[chat_stream command<br/>reqwest + SSE parser]
  end

  ANTHRO[LLM endpoint<br/>/chat/completions OpenAI-compatible]

  UI --> ART
  ART --> RTLR
  RTLR --> LR
  LR --> ADP

  TOOL  -. useAssistantTool .-> RTLR
  TOOLUI -. useAssistantToolUI .-> RTLR
  ATT   -. via unstable_Provider .-> RTLR

  ADP -->|"invoke('chat_stream', ...)"| CMD
  ADP -->|"context.tools.run_python.execute(args)"| PYO
  CMD -->|HTTPS POST stream:true| ANTHRO
  ANTHRO -->|SSE: text_delta / tool_use / message_delta| CMD
  CMD -->|"Channel&lt;StreamEvent&gt;"| ADP

  RTLR <-->|RemoteThreadListAdapter| STORE
  ADP -.history adapter via Provider.-> STORE
```

## Diagram 2 — One chat turn with a tool call (sequence)

```mermaid
sequenceDiagram
  autonumber
  participant U as User
  participant T as Thread UI
  participant R as LocalRuntime
  participant A as tauriChatAdapter
  participant Cmd as Rust chat_stream
  participant Api as LLM endpoint
  participant Py as RunPython.execute

  U->>T: send "plot sin(x)"
  T->>R: composer.send()
  R->>A: run({messages, context.tools, abortSignal})

  rect rgb(238, 245, 255)
    note over A: TURN 0
    A->>Cmd: invoke chat_stream(messages, tools)
    Cmd->>Api: POST /chat/completions (stream:true, tools:[run_python])
    Api-->>Cmd: SSE content_block_delta(text_delta)
    Cmd-->>A: TextDelta
    A-->>R: yield {content:[text]}
    R-->>T: rerender (streamed text)
    Api-->>Cmd: content_block_start(tool_use, id, name)
    Cmd-->>A: ToolUseStart
    Api-->>Cmd: input_json_delta {partial_json}
    Cmd-->>A: ToolUseInputDelta
    Api-->>Cmd: content_block_stop
    Cmd-->>A: ToolUseStop (args parsed)
    Api-->>Cmd: message_delta(stop_reason=tool_use)
    Cmd-->>A: Done
  end

  rect rgb(245, 240, 235)
    note over A: EXECUTE — toolOrder is non-empty
    A->>Py: execute({code:"...matplotlib..."}, {toolCallId, abortSignal})
    Py->>Py: getPyodide() / runPython(code)
    Py-->>A: {stdout, stderr, figures}
    A-->>R: yield {content:[text, tool_call(result)]}
    R-->>T: rerender (figure visible)
    A->>A: conversation.push assistant(text+tool_use), user(tool_result)
  end

  rect rgb(238, 255, 240)
    note over A: TURN 1
    A->>Cmd: invoke chat_stream(extended messages)
    Cmd->>Api: POST (now includes tool_result)
    Api-->>Cmd: text_delta...
    Cmd-->>A: TextDelta (final commentary)
    Api-->>Cmd: message_delta(stop_reason=end_turn)
    Cmd-->>A: Done
  end

  note over A: toolOrder empty → finish
  A-->>R: yield {content, status: complete/stop}; return
  R-->>T: assistant message complete
```

## Diagram 3 — Adapter `run()` control flow

```mermaid
flowchart TD
  Start([runtime calls adapter.run]) --> Init[load settings<br/>build Rust messages from history<br/>build tool defs from context.tools]
  Init --> Key{API key set?}
  Key -- no --> Throw[throw → tool card shows error]
  Key -- yes --> Loop{turn &lt; MAX_TURNS=20}

  Loop --> Stream[streamOneTurn<br/>open Channel, invoke chat_stream]
  Stream --> EvtLoop[consume stream events]
  EvtLoop --> Ev{event kind}
  Ev -- TextDelta --> Yield1[push/extend text part<br/>yield content snapshot] --> EvtLoop
  Ev -- ToolUseStart --> Yield2[append tool-call part argsText=''<br/>yield] --> EvtLoop
  Ev -- ToolUseInputDelta --> Yield3[append to argsText<br/>yield] --> EvtLoop
  Ev -- ToolUseStop --> Yield4[parse argsText → args<br/>yield] --> EvtLoop
  Ev -- Error --> Throw
  Ev -- Done --> Stop[exit inner loop]

  Stop --> Tools{toolOrder.length &gt; 0?}
  Tools -- no --> Finish[yield content + status complete/stop<br/>return]
  Tools -- yes --> Exec[for each tool_use in toolOrder]

  Exec --> Lookup[tool = context.tools[name]]
  Lookup --> Ok{frontend tool with execute?}
  Ok -- no --> ResErr[result = 'No executor', isError=true]
  Ok -- yes --> Run[await tool.execute args]
  Run -->|resolved| ResOk[result = value]
  Run -->|threw| ResErr2[result = err.message, isError=true]
  ResOk --> Patch[patch result onto tool-call part<br/>yield content]
  ResErr --> Patch
  ResErr2 --> Patch
  Patch --> Append[push tool_result to turnToolResults]
  Append --> More{more tools?}
  More -- yes --> Exec
  More -- no --> Extend[conversation.push assistant text+tool_use<br/>conversation.push user tool_results]
  Extend --> Loop

  Loop -- turn ≥ MAX_TURNS --> Incomp[yield content + status incomplete/length]
```

## Wire format — Rust ↔ JS Channel events

The Tauri `Channel<StreamEvent>` carries one variant per chat-completions SSE event of interest (openai.rs parses the provider stream into these). Serde renames with `tag = "kind"`, `rename_all = "camelCase"`, **`rename_all_fields = "camelCase"`** (the third is required — without it variant fields stay snake_case and the JS side reads `undefined`, which was the bug behind the empty-`args` tool loop).

```ts
type StreamEvent =
  | { kind: "textDelta"; text: string }
  | { kind: "toolUseStart"; id: string; name: string }
  | { kind: "toolUseInputDelta"; id: string; partialJson: string }
  | { kind: "toolUseStop"; id: string }
  | { kind: "thinkingStart" | "thinkingDelta" | "thinkingStop"; index: number; text?: string }
  | { kind: "done"; stopReason?: string }
  | { kind: "error"; message: string };
```

Content blocks both directions (the app's internal format, Anthropic-shaped; openai.rs converts to the wire format):

```ts
type ContentBlock =
  | { type: "text"; text: string }
  | { type: "tool_use"; id: string; name: string; input: unknown }
  | { type: "tool_result"; tool_use_id: string; content: string; is_error?: boolean };
```

## Known invariants & gotchas

- **Every `tool_use` in an assistant message MUST be followed by a `tool_result` block in the next user message.** `assistantContent()` synthesizes a placeholder `tool_result` with `is_error: true` for any tool_use that has no `result` set (so a half-completed thread loaded from storage doesn't 400 the next request).
- **The local runtime does NOT auto-execute tools.** Tool execution happens inside `tauriChatAdapter.run()` — that's why the agent loop is implemented in the adapter rather than relying on `maxSteps` alone.
- **Stop reason is unreliable across SSE streams.** The decision whether to execute tools is based on `state.toolOrder.length > 0`, not on `stop_reason === "tool_use"`.
- **Tool args may be empty** — Claude can violate the schema. `RunPythonTool.execute` validates `code` is a non-empty string and throws a model-readable error otherwise.
- **Pyodide cold start** is ~30 s on first call (downloads ~10 MB from jsdelivr). Subsequent calls reuse the same interpreter instance.

## File map

```
src/
  App.tsx                        — wraps everything in AssistantRuntimeProvider
  App.css                        — Tailwind v4 + shadcn neutral theme + dark mode
  components/
    SettingsDialog.tsx           — API key / model / system prompt
    assistant-ui/                — scaffolded by `assistant-ui add thread thread-list`
      thread.tsx, thread-list.tsx, markdown-text.tsx, …
    ui/                          — shadcn primitives (Button, Dialog, Tooltip, …)
  lib/
    chatAdapter.ts               — ChatModelAdapter with inline agent loop
    threadListAdapter.tsx        — RemoteThreadListAdapter for tauri-plugin-store
    storage.ts                   — thread + message persistence
    settings.ts                  — API key / model store
    attachments.ts               — TextFileAttachmentAdapter for code/text
    pyodide.ts                   — lazy Pyodide loader + IPython-style runPython
    utils.ts                     — cn()
  tools/
    runPython.tsx                — makeAssistantTool + makeAssistantToolUI

src-tauri/src/
  lib.rs                         — Tauri Builder, plugins, invoke_handler
  chat.rs                        — chat_stream command + SSE parser
```
