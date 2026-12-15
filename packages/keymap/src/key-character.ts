import type { ShortcutPress } from "./binding-trigger.ts";
import type { TerminalFocusKey } from "./terminal-focus.ts";

/** Fold only uppercase Latin; named keys and other characters must not masquerade as shortcut letters. */
export function desktopLayoutCharacter(key: string): string | undefined {
  if (/^[A-Z]$/.test(key)) return key.toLowerCase();
  return Array.from(key).length === 1 ? key : undefined;
}

/** US keyboards deliver ">" on Shift+Period. Some other layouts deliver "." with Shift. */
export function periodShortcutCharacter(
  press: Pick<ShortcutPress, "key" | "code" | "shiftKey">,
  mapped?: string,
): "." | undefined {
  if (press.key === ".") return ".";
  if (
    press.shiftKey &&
    press.code === "Period" &&
    press.key === ">" &&
    (mapped === undefined || mapped === ".")
  )
    return ".";
}

/** macOS default tab-switching Shift characters must be confirmed jointly by the base key and delivered character. */
export function macosShiftBracket(
  mapped: string | undefined,
  { shiftKey, metaKey, altKey, ctrlKey, key }: TerminalFocusKey,
): "[" | "]" | undefined {
  if (!shiftKey || !metaKey || altKey || ctrlKey) return;
  if (mapped === "[" && key === "{") return "[";
  if (mapped === "]" && key === "}") return "]";
}

/** macOS Meta+Alt letter chords (such as Cmd+Option+B) deliver an Option-modified glyph like "∫"; confirm against the layout base letter. */
export function macosMetaAltLetter(
  mapped: string | undefined,
  { metaKey, altKey, ctrlKey, shiftKey, key }: TerminalFocusKey,
): string | undefined {
  if (!metaKey || !altKey || ctrlKey || shiftKey || mapped === undefined) return;
  const base = desktopLayoutCharacter(mapped);
  const delivered = desktopLayoutCharacter(key);
  if (!base || !delivered || !/^[a-z]$/.test(base)) return;
  if (delivered === base) return base;
  // Reject conflicting ASCII letters when the layout changed before refresh, while accepting Option-modified glyphs such as "∫".
  if (/^[a-z]$/.test(delivered)) return;
  return base;
}

// getLayoutMap only reports base keys. Only accept known Shift characters for US and UK number keys here.
const windowsShiftSymbols: Readonly<Record<string, readonly string[]>> = {
  "1": ["!"],
  "2": ["@", '"'],
  "3": ["#", "£"],
  "4": ["$"],
  "5": ["%"],
  "6": ["^"],
  "7": ["&"],
  "8": ["*"],
  "9": ["("],
};

export function windowsTabCharacter(
  delivered: string,
  mapped: string | undefined,
): string | undefined {
  // Layouts such as AZERTY may deliver digits only after Shift; conservatively allow through unless the base key already maps to another digit.
  if (/^[1-9]$/.test(delivered))
    return mapped && /^\d$/.test(mapped) && mapped !== delivered ? undefined : delivered;
  if (
    mapped &&
    Object.hasOwn(windowsShiftSymbols, mapped) &&
    windowsShiftSymbols[mapped]?.includes(delivered)
  )
    return mapped;
}

/** Default font-size keys only adapt symbols confirmed by the current event and known Shift base keys. */
export function desktopFontCharacter(
  delivered: string,
  mapped: string | undefined,
  shift: boolean,
): string | undefined {
  const symbol = ["+", "=", "-", "0"].includes(delivered);
  if (symbol && (mapped === undefined || mapped === delivered)) return delivered;
  if (!shift || mapped === undefined) return;

  if (delivered === "+" && !/^\p{Letter}$/u.test(mapped)) return delivered;
  // Both US Shift+0 and French AZERTY Shift+à map to font-reset.
  if ((mapped === "0" && delivered === ")") || (mapped === "à" && delivered === "0")) return "0";
  // US minus key produces underscore. AZERTY's delivered digit 6 continues to serve tab navigation.
  if (mapped === "-" && delivered === "_") return "-";
}
