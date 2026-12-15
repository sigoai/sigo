import { MAX_LAYOUT_NAME_LENGTH } from "@sigo/layout/contract";
import { useRef, type KeyboardEvent } from "react";

import { consumeFocusKey } from "./shortcuts.ts";

// Inline rename shared by the Space breadcrumb and Tab buttons.

/** Inline rename: Enter or blur commits, Esc cancels; Enter during IME composition does not commit. */
export function RenameField({
  label,
  value,
  onDone,
  onCancel,
  pane = false,
}: {
  label: string;
  pane?: boolean;
  value: string;
  onDone: (name: string, restore: boolean) => void;
  onCancel: (restore: boolean) => void;
}) {
  // After committing on Enter the input unmounts and the browser fires a trailing blur; honor only the first settlement.
  const settled = useRef(false);
  const composing = useRef(false);
  function finish(apply: boolean, name: string, restore: boolean) {
    if (settled.current) return;
    settled.current = true;
    if (apply) onDone(name, restore);
    else onCancel(restore);
  }
  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (
      composing.current ||
      event.nativeEvent.isComposing ||
      (event.key !== "Enter" && event.key !== "Escape")
    )
      return;
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (!consumeFocusKey(event.nativeEvent)) return;
    event.stopPropagation();
    finish(event.key === "Enter", event.currentTarget.value, true);
  }
  return (
    <input
      aria-label={label}
      defaultValue={value}
      maxLength={MAX_LAYOUT_NAME_LENGTH}
      autoFocus
      onFocus={(event) => event.currentTarget.select()}
      onKeyDown={onKeyDown}
      onCompositionStart={() => {
        composing.current = true;
      }}
      onCompositionEnd={() => {
        composing.current = false;
      }}
      onBlur={(event) => finish(!composing.current, event.currentTarget.value, false)}
      className={
        pane
          ? "pane-name-editor relative z-2 -ml-pane-name-padding h-pane-name-height shrink-0 rounded-inner px-pane-name-padding text-body font-semibold text-fg ring-1 ring-line-well-focus outline-none ring-inset"
          : "h-7 w-40 flex-none rounded-capsule border border-line-well-focus bg-fill-regular px-2 font-medium text-fg outline-none"
      }
    />
  );
}
