// UI copy, overridable via the `labels` map in ai-playground.json
// (snake_case keys). Components render the defaults synchronously and
// re-render once the config arrives.

import { useSyncExternalStore } from "react";

import { getConfig } from "./models";

export const DEFAULT_LABELS = {
  welcome_title: "Hello there!",
  welcome_subtitle: "How can I help you today?",
  composer_placeholder: "Send a message...",
} as const;

export type Labels = { [K in keyof typeof DEFAULT_LABELS]: string };

let cache: Labels = { ...DEFAULT_LABELS };
let kicked = false;
const subs = new Set<() => void>();

function kick() {
  if (kicked) return;
  kicked = true;
  getConfig()
    .then((cfg) => {
      cache = { ...DEFAULT_LABELS, ...cfg.labels };
      for (const cb of subs) cb();
    })
    .catch(() => {});
}

export function useLabels(): Labels {
  return useSyncExternalStore(
    (cb) => {
      subs.add(cb);
      kick();
      return () => {
        subs.delete(cb);
      };
    },
    () => cache,
  );
}
