#!/usr/bin/env bash
# Runs the WebdriverIO Tauri e2e suite.
#
# The app is launched by tauri-driver with the env inherited from this
# process. When the repo is opened inside the VS Code snap, its environment
# leaks /snap/code/* glibc/GTK/LOCPATH paths that break loading the
# app's native binary (e.g. "undefined symbol __libc_pthread_init"). Scrub
# those snap-leaked variables so the real system libraries are used.
set -euo pipefail
cd "$(dirname "$0")/.."

# Unset every variable the VS Code snap injected (all *_VSCODE_SNAP_ORIG plus
# the ones it rewrote in place), which point at /snap/code/... libs.
for var in $(env | cut -d= -f1 | grep -E '_VSCODE_SNAP_ORIG$' || true); do
  unset "$var"
done
for var in GTK_PATH GTK_EXE_PREFIX GTK_IM_MODULE_FILE GIO_MODULE_DIR LOCPATH \
           XDG_DATA_DIRS XDG_DATA_HOME GSETTINGS_SCHEMA_DIR; do
  unset "$var"
done
# Home is the only path tauri-driver/WebKit still need vs. the snap's cache.
export XDG_CONFIG_HOME="${XDG_CONFIG_HOME:-$HOME/.config}"
export XDG_DATA_HOME="${XDG_DATA_HOME:-$HOME/.local/share}"

# WebKitGTK is unstable under software GL in this headless/VM environment —
# the webview can crash mid-stream while rendering SSE updates. Force software
# composition so rendering doesn't touch DRI and survives long streaming runs.
export WEBKIT_DISABLE_DMABUF_RENDERER=1
export WEBKIT_DISABLE_COMPOSITING_MODE=1
export LIBGL_ALWAYS_SOFTWARE=1

# Explicitly point the app at the repo config + load the repo-root .env
# (fresh LiteLLM key / kripos medium model) regardless of the launch cwd.
# .env lives one level above tauri_chat/, at the workspace root.
ROOT="$(cd "$(dirname "$0")/../.." && pwd -P)"
export AI_PLAYGROUND_CONFIG="$(pwd -P)/ai-playground.json"
ROOT_ENV="$ROOT/.env"
if [ -f "$ROOT_ENV" ]; then
  set -a
  # shellcheck disable=SC1090
  . "$ROOT_ENV"
  set +a
fi

exec pnpm run test:e2e:wdio "$@"
