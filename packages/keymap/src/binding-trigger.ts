import {
  shortcutTriggerSchema,
  type ShortcutModifier,
  type ShortcutTrigger,
} from "./binding-schema.ts";
import type { TerminalFocusKey } from "./terminal-focus.ts";

export type ShortcutPress = TerminalFocusKey & {
  readonly code: string;
  readonly character?: string | undefined;
  readonly isComposing?: boolean;
  readonly altGraph?: boolean;
};

const MODIFIERS = [
  ["Control", "ctrlKey"],
  ["Alt", "altKey"],
  ["Shift", "shiftKey"],
  ["Meta", "metaKey"],
] as const satisfies ReadonlyArray<readonly [ShortcutModifier, keyof TerminalFocusKey]>;

const symbols: Readonly<Record<string, string>> = {
  Comma: ",",
  Plus: "+",
  Minus: "-",
  Equal: "=",
};

// When NumLock is off, code retains the numpad position while key switches to the navigation key.
const keypadNamedKeys: Readonly<Record<string, string>> = {
  NumpadEnter: "Enter",
  Numpad0: "Insert",
  Numpad1: "End",
  Numpad2: "ArrowDown",
  Numpad3: "PageDown",
  Numpad4: "ArrowLeft",
  Numpad5: "Clear",
  Numpad6: "ArrowRight",
  Numpad7: "Home",
  Numpad8: "ArrowUp",
  Numpad9: "PageUp",
  NumpadDecimal: "Delete",
  NumpadComma: "Delete",
  NumpadClear: "Clear",
};

export function shortcutCharacter(key: string): string {
  const lower = key.toLowerCase();
  return /^\p{Letter}$/u.test(key) && /^\p{Letter}$/u.test(lower) ? lower : key;
}

export function isHardProtectedShortcut(press: ShortcutPress): boolean {
  return (
    press.isComposing ||
    press.altGraph ||
    ["Dead", "Process"].includes(press.key) ||
    // Preserve AltGr-produced non-ASCII symbols/diacritics delivered via synthesized Ctrl+Alt on Windows,
    // while allowing genuine Ctrl+Alt+<ASCII letter> workbench shortcuts such as Ctrl+Alt+B.
    (press.ctrlKey && press.altKey && /^\P{C}$/u.test(press.key) && !/^[a-z]$/i.test(press.key))
  );
}

export function captureShortcutTrigger(
  mode: "character" | "physical",
  press: ShortcutPress,
): ShortcutTrigger | undefined {
  if (
    isHardProtectedShortcut(press) ||
    /^(?:Alt|AltGraph|Control|Shift|Meta|CapsLock|NumLock|ScrollLock|Unidentified)$/.test(press.key)
  )
    return;
  const modifiers = MODIFIERS.filter(([, key]) => press[key]).map(([modifier]) => modifier);
  const candidate =
    mode === "physical"
      ? { kind: "physical", code: press.code, modifiers }
      : {
          kind: /^\P{C}$/u.test(press.key) ? "character" : "named",
          key: shortcutCharacter(press.key),
          modifiers,
        };
  const parsed = shortcutTriggerSchema.safeParse(candidate);
  return parsed.success ? parsed.data : undefined;
}

export function triggerFromDefault(chord: string): ShortcutTrigger | undefined {
  const parts = chord.split("+");
  const name = parts.pop();
  if (!name) return;
  const modifiers = MODIFIERS.map(([key]) => key).filter((key) =>
    parts.includes(key === "Control" ? "Ctrl" : key),
  );
  const key = symbols[name] ?? shortcutCharacter(name);
  if (/^(?:Key[A-Z]|Digit[0-9]|Numpad\w+)$/.test(name))
    return { kind: "physical", code: name, modifiers };
  return /^\P{C}$/u.test(key)
    ? { kind: "character", key, modifiers }
    : { kind: "named", key, modifiers };
}

export function matchesShortcutTrigger(
  trigger: ShortcutTrigger,
  press: ShortcutPress,
  character: string = press.key,
): boolean {
  if (!MODIFIERS.every(([name, key]) => trigger.modifiers.includes(name) === press[key]))
    return false;
  if (trigger.kind === "physical") return trigger.code === press.code;
  if (trigger.kind === "named") return trigger.key === press.key;
  return shortcutCharacter(trigger.key) === shortcutCharacter(character);
}

const APPLE_KEY_LABELS: Readonly<Record<string, string>> = {
  ArrowLeft: "←",
  ArrowRight: "→",
  ArrowUp: "↑",
  ArrowDown: "↓",
  Backspace: "⌫",
  Escape: "Esc",
};

const PC_KEY_LABELS: Readonly<Record<string, string>> = {
  ArrowLeft: "Left",
  ArrowRight: "Right",
  ArrowUp: "Up",
  ArrowDown: "Down",
};

/** The name of a key on Windows and Linux. */
export function pcKeyLabel(name: string): string {
  return PC_KEY_LABELS[name] ?? name;
}

/** The name of a key as a Mac keyboard prints it. */
export function appleKeyLabel(name: string): string {
  return APPLE_KEY_LABELS[name] ?? name;
}

export function shortcutTriggerLabel(trigger: ShortcutTrigger, apple: boolean): string {
  const label =
    trigger.kind === "physical"
      ? trigger.code
      : trigger.key === " "
        ? "Space"
        : trigger.kind === "character" && /^[a-z]$/.test(trigger.key)
          ? trigger.key.toUpperCase()
          : trigger.key;
  const modifiers = MODIFIERS.map(([key]) => key).filter((key) => trigger.modifiers.includes(key));
  if (!apple)
    return [...modifiers.map((key) => (key === "Control" ? "Ctrl" : key)), pcKeyLabel(label)].join(
      "+",
    );
  const appleModifiers = { Control: "⌃", Alt: "⌥", Shift: "⇧", Meta: "⌘" };
  return [...modifiers.map((key) => appleModifiers[key]), appleKeyLabel(label)].join("");
}

export function projectedShortcutPress(
  trigger: ShortcutTrigger,
  layout?: ReadonlyMap<string, string>,
): ShortcutPress {
  const physicalKey =
    trigger.kind === "physical"
      ? (layout?.get(trigger.code) ??
        (/^Key[A-Z]$/.test(trigger.code)
          ? trigger.code.slice(3).toLowerCase()
          : /^Digit[0-9]$/.test(trigger.code)
            ? trigger.code.slice(5)
            : trigger.code))
      : trigger.key;
  const code =
    trigger.kind === "physical"
      ? trigger.code
      : /^[a-z]$/i.test(trigger.key)
        ? `Key${trigger.key.toUpperCase()}`
        : /^\d$/.test(trigger.key)
          ? `Digit${trigger.key}`
          : trigger.key === "`"
            ? "Backquote"
            : trigger.key;
  return {
    key: physicalKey,
    code,
    ctrlKey: trigger.modifiers.includes("Control"),
    altKey: trigger.modifiers.includes("Alt"),
    metaKey: trigger.modifiers.includes("Meta"),
    shiftKey: trigger.modifiers.includes("Shift"),
  };
}

export function shortcutTriggersOverlap(
  first: ShortcutTrigger,
  second: ShortcutTrigger,
  layout?: ReadonlyMap<string, string>,
): boolean {
  if (
    first.modifiers.length !== second.modifiers.length ||
    !first.modifiers.every((key) => second.modifiers.includes(key))
  )
    return false;
  if (first.kind === "physical" && second.kind === "physical") return first.code === second.code;
  if (first.kind !== "physical" && second.kind !== "physical")
    return (
      first.kind === second.kind && shortcutCharacter(first.key) === shortcutCharacter(second.key)
    );
  const physical = first.kind === "physical" ? first : second;
  const semantic = first.kind !== "physical" ? first : second;
  if (physical.kind !== "physical" || semantic.kind === "physical") return false;
  if (semantic.kind === "named")
    return physical.code === semantic.key || keypadNamedKeys[physical.code] === semantic.key;
  if (physical.code === "Space") return semantic.key === " ";
  if (physical.code === "NumpadAdd") return semantic.key === "+";
  if (physical.code === "NumpadSubtract") return semantic.key === "-";
  if (/^Numpad\d$/.test(physical.code)) return semantic.key === physical.code.slice(-1);
  if (
    /^(?:F\d+|Arrow\w+|Enter|Escape|Tab|Backspace|Delete|Insert|Home|End|PageUp|PageDown)$/.test(
      physical.code,
    )
  )
    return false;
  // No Latin layout has a letter on the digit row.
  if (/^Digit\d$/.test(physical.code) && /^[a-z]$/i.test(semantic.key)) return false;
  // getLayoutMap only returns unshifted base glyphs, so it cannot rule out characters produced with Option.
  if (physical.modifiers.includes("Alt")) return true;
  const observed = layout?.get(physical.code);
  if (observed === undefined) return true;
  if (physical.modifiers.includes("Shift") && !/^\p{Letter}$/u.test(observed)) return true;
  return shortcutCharacter(observed) === shortcutCharacter(semantic.key);
}
