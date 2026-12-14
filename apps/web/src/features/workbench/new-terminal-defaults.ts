import type { KeyboardEvent } from "react";

import { isRunPresetId, type RunPresetId } from "./new-terminal.ts";
import { canRunShortcut } from "./shortcuts.ts";

// New terminal dialog defaults: the last-used program preset and the Cmd/Ctrl+Enter submit chord.

const LAST_RUN_KEY = "sigo:new-terminal:last-run";

export function readLastRun(): RunPresetId | undefined {
  try {
    const stored = localStorage.getItem(LAST_RUN_KEY);
    return isRunPresetId(stored) ? stored : undefined;
  } catch {
    // Storage may be unavailable in private browsing or restricted contexts; fall back to default preset.
    return undefined;
  }
}

export function saveLastRun(id: RunPresetId | undefined) {
  try {
    if (id) localStorage.setItem(LAST_RUN_KEY, id);
  } catch {
    // Failing to persist the last-used preset only affects the default selection.
  }
}

/** Cmd+Enter (Ctrl+Enter on Windows / Linux) submits; ignores Enter during IME composition. */
export function submitOnModEnter(event: KeyboardEvent<HTMLFormElement>) {
  if (
    event.key !== "Enter" ||
    !(event.metaKey || event.ctrlKey) ||
    !canRunShortcut(event.nativeEvent)
  )
    return;
  event.preventDefault();
  event.currentTarget.requestSubmit();
}
