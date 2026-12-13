// Key classification helpers for the terminal input layer (view-input.ts).
import { isTerminalTextChord } from "./input/keyboard.ts";
import type { TerminalKeyEvent, TerminalOptionKey } from "./view-api.ts";

export function optionSide(event: KeyboardEvent): "left" | "right" | undefined {
  if (event.key !== "Alt") return;
  if (event.code === "AltLeft") return "left";
  if (event.code === "AltRight") return "right";
}

export function canEditLine(event: KeyboardEvent, side: ReturnType<typeof optionSide>): boolean {
  return (
    event.cancelable &&
    !side &&
    !event.isComposing &&
    event.keyCode !== 229 &&
    !event.getModifierState("AltGraph") &&
    !isTerminalTextChord(event)
  );
}

export function repeatOf(
  press: TerminalKeyEvent,
  current: TerminalKeyEvent | null,
  mods: number,
): TerminalKeyEvent {
  const { code, unshifted } = press;
  const text = current ? current.text : press.text;
  return {
    action: "repeat",
    code,
    mods,
    ...(text !== undefined && { text }),
    ...(unshifted !== undefined && { unshifted }),
  };
}

export interface PressedKey {
  readonly key: TerminalKeyEvent;
  readonly textChord: boolean;
  readonly optionKey: TerminalOptionKey | undefined;
  readonly chordMods: number;
  latestMods: number;
}
