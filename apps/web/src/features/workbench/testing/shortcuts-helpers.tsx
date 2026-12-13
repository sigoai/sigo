// Shared Web shortcut fixtures: split-right actuator rendered inside the keymap layer and the
// layout-confirmed menu label probe.
import type { DesktopShortcutSnapshot } from "@sigo/keymap/desktop-contract";

import { useShortcut } from "../shortcuts.ts";

/** Layout-confirmed defaults show their chord in the native menu; unconfirmed ones say so instead. */
export function layoutConfirmed(snapshot: DesktopShortcutSnapshot | undefined, id: string) {
  const labels = snapshot?.menu.find(({ action }) => action === id)?.labels;
  return labels !== undefined && labels[0] !== "Keyboard layout unconfirmed";
}

// jsdom takes the non-Apple branch, so split-right is Ctrl+Shift+O.

export function SplitRight({ onSplitRight }: { onSplitRight: () => void | false }) {
  useShortcut("split-right", onSplitRight);
  return <textarea data-terminal-input-active aria-label="终端输入" />;
}
