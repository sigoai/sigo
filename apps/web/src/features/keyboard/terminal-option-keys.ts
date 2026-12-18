import type { TerminalOptionMode } from "@sigo/keymap";
import { createStore } from "@sigo/state";
import { useStore } from "@sigo/state/react";

import { readTerminalOptionMode } from "../settings/terminal-keyboard-preferences.ts";

export interface OptionKeyMapping {
  readonly unshifted: number;
  readonly text: string;
}

type Host = "desktop" | "web";
// oxlint-disable-next-line sigo/derive-from-schema -- Keyboard Option key side is unrelated to layout MovePaneZone.
type Side = "left" | "right";

const optionSides = createStore<Record<Host, ReadonlySet<Side>>>(
  () => ({ desktop: new Set(), web: new Set() }),
  { register: true },
);

export function canIdentifyOptionSides(host: Host): boolean {
  return optionSides.getState()[host].size === 2;
}

export function useOptionSideCapability(host: Host): boolean {
  return useStore(optionSides, (state) => state[host].size === 2);
}

export function observeOptionSide(host: Host, side: Side) {
  const sides = optionSides.getState()[host];
  if (!sides.has(side)) optionSides.setState({ [host]: new Set([...sides, side]) });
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

export function confirmedOptionKey(event: KeyboardEvent): OptionKeyMapping | undefined {
  if (event.getModifierState("CapsLock")) return;
  const confirmed = confirmedKeys.get(event.code);
  const unshifted = confirmed?.unshifted?.codePointAt(0);
  const text = event.shiftKey ? confirmed?.shifted : confirmed?.unshifted;
  if (unshifted !== undefined && text !== undefined) return { unshifted, text };
}
