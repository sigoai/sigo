import type { TerminalOptionMode } from "@sigo/keymap";
import type { TerminalOptionKey } from "@sigo/terminal-view";

import { readTerminalOptionMode } from "../settings/terminal-keyboard-preferences.ts";

type Host = "desktop" | "web";
type Side = "left" | "right";

const observedSides: Record<Host, Set<Side>> = { desktop: new Set(), web: new Set() };
const listeners = new Set<() => void>();

export function canIdentifyOptionSides(host: Host): boolean {
  return observedSides[host].size === 2;
}

export function subscribeOptionSideCapability(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function observeOptionSide(host: Host, side: Side) {
  const sides = observedSides[host];
  if (sides.has(side)) return;
  sides.add(side);
  if (sides.size === 2) for (const listener of listeners) listener();
}

export function effectiveOptionMode(
  mode: TerminalOptionMode,
  capable: boolean,
): TerminalOptionMode {
  return !capable && (mode === "leftAlt" || mode === "rightAlt") ? "native" : mode;
}

export function optionModeForInput(host: Host): TerminalOptionMode {
  return effectiveOptionMode(readTerminalOptionMode(host), canIdentifyOptionSides(host));
}

type ObservedKey = { unshifted?: string; shifted?: string };
const confirmedKeys = new Map<string, ObservedKey>();

export function resetOptionLayout() {
  confirmedKeys.clear();
}

export function confirmOptionLayoutKey(
  event: KeyboardEvent,
  layout: ReadonlyMap<string, string> | undefined,
) {
  if (
    !event.isTrusted ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.getModifierState("CapsLock") ||
    !/^\P{C}$/u.test(event.key)
  )
    return;
  const base = layout?.get(event.code);
  if (!base) return;
  const known = confirmedKeys.get(event.code);
  if (!event.shiftKey) {
    if (base !== event.key) confirmedKeys.delete(event.code);
    else confirmedKeys.set(event.code, { ...known, unshifted: base });
  } else if (known?.unshifted === base) {
    confirmedKeys.set(event.code, { ...known, shifted: event.key });
  }
}

export function confirmedOptionKey(event: KeyboardEvent): TerminalOptionKey | undefined {
  if (event.getModifierState("CapsLock")) return;
  const confirmed = confirmedKeys.get(event.code);
  const unshifted = confirmed?.unshifted?.codePointAt(0);
  const text = event.shiftKey ? confirmed?.shifted : confirmed?.unshifted;
  if (unshifted !== undefined && text !== undefined) return { unshifted, text };
}
