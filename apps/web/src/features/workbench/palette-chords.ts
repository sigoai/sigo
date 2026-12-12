import type { CommandPlatform, DefaultBindings } from "@sigo/commands";
import { shortcutChordLabel } from "@sigo/keymap";

// Chords that act inside the Command palette on the selected item (ADR-0065): labels match what the key handler
// accepts, because both read the item Command's bindings.

export interface ChordPress {
  readonly key: string;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
}

/** `Cmd+K` on macOS, `Ctrl+K` elsewhere: opens the selected item's action panel. */
export function actionPanelChord(platform: CommandPlatform): string {
  return platform === "macos" ? "Meta+k" : "Ctrl+k";
}

export function chordLabel(chord: string, platform: CommandPlatform): string {
  return shortcutChordLabel(chord, platform).replace(/Enter$/, "↵");
}

export function chordLabels(bindings: DefaultBindings, platform: CommandPlatform): string[] {
  return bindings[platform].map((chord) => chordLabel(chord, platform));
}

/** Whether `press` is `chord` (keymap syntax, for example `Meta+Shift+f`) with exactly its modifiers. */
export function pressMatchesChord(chord: string, press: ChordPress): boolean {
  const parts = chord.split("+");
  const name = parts.pop();
  if (
    !name ||
    press.metaKey !== parts.includes("Meta") ||
    press.ctrlKey !== parts.includes("Ctrl") ||
    press.altKey !== parts.includes("Alt") ||
    press.shiftKey !== parts.includes("Shift")
  )
    return false;
  return name.length === 1 ? press.key.toLowerCase() === name.toLowerCase() : press.key === name;
}
