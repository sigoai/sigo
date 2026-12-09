// Static key tables for the pure TypeScript key encoder (ADR-0047 decision 5). Ported from the pinned Ghostty commit
// (src/input/function_keys.zig, src/input/kitty.zig, and `Key.codepoint()` in src/input/key.zig), keyed by W3C `KeyboardEvent.code`.
// React-free, data only.

/** Modifier bits shared with `KeyInput.mods` (same layout as Ghostty `Mods`). */
export const MOD = {
  shift: 1,
  ctrl: 2,
  alt: 4,
  super: 8,
  capsLock: 16,
  numLock: 32,
} as const;

/** Bindable modifiers only (shift, ctrl, alt, super). */
export const BINDING_MASK = 0x0f;

/** xterm modifier parameter (1 + shift 1 + alt 2 + ctrl 4 + meta 8) for non-empty binding mods. */
export function xtermModifier(binding: number): number {
  return (
    1 +
    ((binding & MOD.shift) !== 0 ? 1 : 0) +
    ((binding & MOD.alt) !== 0 ? 2 : 0) +
    ((binding & MOD.ctrl) !== 0 ? 4 : 0) +
    ((binding & MOD.super) !== 0 ? 8 : 0)
  );
}

type Mode = "any" | "normal" | "application";

/** One PC-style function key entry (Ghostty `function_keys.Entry`). */
export interface FunctionKeyEntry {
  /** Exact binding mods required; 0 means "no mods" unless `modsEmptyIsAny`. */
  readonly mods: number;
  readonly modsEmptyIsAny: boolean;
  readonly cursor: Mode;
  readonly keypad: Mode;
  /** `set`: only when modifyOtherKeys 2 is off; `setOther`: only when it is on. */
  readonly modifyOtherKeys: "any" | "set" | "setOther";
  readonly sequence: string;
  readonly sequenceDecbkm?: string;
}

const entry = (
  sequence: string,
  options: Partial<Omit<FunctionKeyEntry, "sequence">> = {},
): FunctionKeyEntry => ({
  mods: 0,
  modsEmptyIsAny: true,
  cursor: "any",
  keypad: "any",
  modifyOtherKeys: "any",
  sequence,
  ...options,
});

/** Ghostty `function_keys.modifiers`: modifier sets whose xterm parameter is index + 2. */
const MODIFIER_SETS: readonly number[] = Array.from({ length: 15 }, (_, index) => {
  const bits = index + 1;
  return (
    ((bits & 1) !== 0 ? MOD.shift : 0) |
    ((bits & 2) !== 0 ? MOD.alt : 0) |
    ((bits & 4) !== 0 ? MOD.ctrl : 0) |
    ((bits & 8) !== 0 ? MOD.super : 0)
  );
});

/** One entry per modifier set; `{}` in `format` is replaced by the xterm modifier parameter. */
function pcStyle(format: string, options: Partial<FunctionKeyEntry> = {}): FunctionKeyEntry[] {
  return MODIFIER_SETS.map((mods, index) =>
    entry(format.replace("{}", String(index + 2)), { ...options, mods }),
  );
}

function cursorKey(normal: string, application: string): FunctionKeyEntry[] {
  return [entry(normal, { cursor: "normal" }), entry(application, { cursor: "application" })];
}

function kpKeys(suffix: string, normal: string): FunctionKeyEntry[] {
  return [
    entry(`\x1bO${suffix}`, { modsEmptyIsAny: false, keypad: "application" }),
    ...pcStyle(`\x1bO{}${suffix}`, { keypad: "application" }),
    entry(normal, { keypad: "normal" }),
  ];
}

function arrow(final: string): FunctionKeyEntry[] {
  return [...pcStyle(`\x1b[1;{}${final}`), ...cursorKey(`\x1b[${final}`, `\x1bO${final}`)];
}

function tilde(code: number): FunctionKeyEntry[] {
  return [...pcStyle(`\x1b[${code};{}~`), entry(`\x1b[${code}~`)];
}

function fKey(format: string, plain: string): FunctionKeyEntry[] {
  return [...pcStyle(format), entry(plain)];
}

const S = MOD.shift;
const C = MOD.ctrl;
const A = MOD.alt;
const U = MOD.super;

/** Every non-empty binding modifier set, in Ghostty table order. */
function modifyOther(
  code: number,
  sets: readonly (readonly [number, "set" | "setOther" | "any", string?])[],
): FunctionKeyEntry[] {
  return sets.map(([mods, modifyOtherKeys, sequence]) =>
    entry(sequence ?? `\x1b[27;${xtermModifier(mods)};${code}~`, { mods, modifyOtherKeys }),
  );
}

const BACKSPACE_SETS = [S, A, A | S, C | S, A | C, A | S | C, U, U | S, A | U, A | U | S, U | C];
const BACKSPACE_SETS_TAIL = [U | C | S, A | U | C, A | U | C | S];
const BACKSPACE_NORMAL: Readonly<Record<number, string>> = {
  [S]: "\x7f",
  [A]: "\x1b\x7f",
  [A | S]: "\x1b\x7f",
  [C | S]: "\x08",
  [A | C]: "\x1b\x08",
  [A | S | C]: "\x1b\x08",
  [U]: "\x7f",
  [U | S]: "\x7f",
  [A | U]: "\x1b\x7f",
  [A | U | S]: "\x1b\x7f",
  [U | C]: "\x08",
  [U | C | S]: "\x08",
  [A | U | C]: "\x1b\x08",
  [A | U | C | S]: "\x1b\x08",
};
const BACKSPACE_ORDER = [...BACKSPACE_SETS, ...BACKSPACE_SETS_TAIL];

/** Non-empty binding mod sets in the order Ghostty lists the CSI 27 "everything else" entries for Tab/Enter/Escape. */
const CSI27_ORDER = [
  A | S,
  C,
  C | S,
  A | C,
  A | C | S,
  U,
  U | S,
  A | U,
  A | U | S,
  U | C,
  U | C | S,
];
const CSI27_TAIL = [A | U | C, A | U | C | S];

/** PC-style function key entries keyed by W3C code (Ghostty `function_keys.keys`). */
export const FUNCTION_KEYS: ReadonlyMap<string, readonly FunctionKeyEntry[]> = new Map<
  string,
  readonly FunctionKeyEntry[]
>([
  ["ArrowUp", arrow("A")],
  ["ArrowDown", arrow("B")],
  ["ArrowRight", arrow("C")],
  ["ArrowLeft", arrow("D")],
  ["Home", arrow("H")],
  ["End", arrow("F")],
  ["Insert", tilde(2)],
  ["Delete", tilde(3)],
  ["PageUp", tilde(5)],
  ["PageDown", tilde(6)],
  ["Help", tilde(28)],
  ["ContextMenu", tilde(29)],
  ["F1", fKey("\x1b[1;{}P", "\x1bOP")],
  ["F2", fKey("\x1b[1;{}Q", "\x1bOQ")],
  ["F3", fKey("\x1b[13;{}~", "\x1bOR")],
  ["F4", fKey("\x1b[1;{}S", "\x1bOS")],
  ...(
    [
      [5, 15],
      [6, 17],
      [7, 18],
      [8, 19],
      [9, 20],
      [10, 21],
      [11, 23],
      [12, 24],
      [13, 25],
      [14, 26],
      [15, 28],
      [16, 29],
      [17, 31],
      [18, 32],
      [19, 33],
      [20, 34],
      [21, 42],
      [22, 43],
      [23, 44],
      [24, 45],
      [25, 46],
    ] as const
  ).map(([key, code]): [string, FunctionKeyEntry[]] => [`F${key}`, tilde(code)]),
  ...(["p", "q", "r", "s", "t", "u", "v", "w", "x", "y"] as const).map(
    (suffix, digit): [string, FunctionKeyEntry[]] => [
      `Numpad${digit}`,
      kpKeys(suffix, String(digit)),
    ],
  ),
  ["NumpadDecimal", kpKeys("n", ".")],
  ["NumpadDivide", kpKeys("o", "/")],
  ["NumpadMultiply", kpKeys("j", "*")],
  ["NumpadSubtract", kpKeys("m", "-")],
  ["NumpadAdd", kpKeys("k", "+")],
  ["NumpadEnter", kpKeys("M", "\r")],
  ["NumpadUp", arrow("A")],
  ["NumpadDown", arrow("B")],
  ["NumpadRight", arrow("C")],
  ["NumpadLeft", arrow("D")],
  ["NumpadBegin", arrow("E")],
  ["NumpadHome", arrow("H")],
  ["NumpadEnd", arrow("F")],
  ["NumpadInsert", tilde(2)],
  ["NumpadDelete", tilde(3)],
  ["NumpadPageUp", tilde(5)],
  ["NumpadPageDown", tilde(6)],
  [
    "Backspace",
    [
      ...BACKSPACE_ORDER.map((mods) =>
        entry(BACKSPACE_NORMAL[mods] ?? "", { mods, modifyOtherKeys: "set" }),
      ),
      ...modifyOther(
        127,
        BACKSPACE_ORDER.map((mods) => [mods, "setOther"] as const),
      ),
      entry("\x08", { mods: C, sequenceDecbkm: "\x7f" }),
      entry("\x7f", { sequenceDecbkm: "\x08" }),
    ],
  ],
  [
    "Tab",
    [
      entry("\x1b[Z", { mods: S, modifyOtherKeys: "set" }),
      entry("\x1b\t", { mods: A, modifyOtherKeys: "set" }),
      ...modifyOther(9, [
        [S, "setOther"],
        [A, "setOther"],
        ...[...CSI27_ORDER, ...CSI27_TAIL].map((mods) => [mods, "any"] as const),
      ]),
      entry("\t"),
    ],
  ],
  [
    "Enter",
    [
      ...modifyOther(13, [[S, "any"]]),
      entry("\x1b\r", { mods: A, modifyOtherKeys: "set" }),
      ...modifyOther(13, [
        [A, "setOther"],
        ...[...CSI27_ORDER, ...CSI27_TAIL].map((mods) => [mods, "any"] as const),
      ]),
      entry("\r"),
    ],
  ],
  [
    "Escape",
    [
      ...modifyOther(27, [[S, "any"]]),
      entry("\x1b\x1b", { mods: A, modifyOtherKeys: "set" }),
      ...modifyOther(27, [
        [A, "setOther"],
        ...[...CSI27_ORDER, ...CSI27_TAIL].map((mods) => [mods, "any"] as const),
      ]),
      entry("\x1b"),
    ],
  ],
]);

/** Kitty keyboard protocol functional key (Ghostty `kitty.Entry`). */
export interface KittyKeyEntry {
  readonly code: number;
  readonly final: string;
  readonly modifier: boolean;
}

const KITTY_RAW: readonly (readonly [string, number, string, boolean?])[] = [
  ["Escape", 27, "u"],
  ["Enter", 13, "u"],
  ["Tab", 9, "u"],
  ["Backspace", 127, "u"],
  ["Insert", 2, "~"],
  ["Delete", 3, "~"],
  ["ArrowLeft", 1, "D"],
  ["ArrowRight", 1, "C"],
  ["ArrowUp", 1, "A"],
  ["ArrowDown", 1, "B"],
  ["PageUp", 5, "~"],
  ["PageDown", 6, "~"],
  ["Home", 1, "H"],
  ["End", 1, "F"],
  ["CapsLock", 57358, "u", true],
  ["ScrollLock", 57359, "u"],
  ["NumLock", 57360, "u", true],
  ["PrintScreen", 57361, "u"],
  ["Pause", 57362, "u"],
  ["F1", 1, "P"],
  ["F2", 1, "Q"],
  ["F3", 13, "~"],
  ["F4", 1, "S"],
  ["F5", 15, "~"],
  ["F6", 17, "~"],
  ["F7", 18, "~"],
  ["F8", 19, "~"],
  ["F9", 20, "~"],
  ["F10", 21, "~"],
  ["F11", 23, "~"],
  ["F12", 24, "~"],
  ...Array.from({ length: 13 }, (_, index) => [`F${index + 13}`, 57376 + index, "u"] as const),
  ...Array.from({ length: 10 }, (_, index) => [`Numpad${index}`, 57399 + index, "u"] as const),
  ["NumpadDecimal", 57409, "u"],
  ["NumpadDivide", 57410, "u"],
  ["NumpadMultiply", 57411, "u"],
  ["NumpadSubtract", 57412, "u"],
  ["NumpadAdd", 57413, "u"],
  ["NumpadEnter", 57414, "u"],
  ["NumpadEqual", 57415, "u"],
  ["NumpadSeparator", 57416, "u"],
  ["NumpadLeft", 57417, "u"],
  ["NumpadRight", 57418, "u"],
  ["NumpadUp", 57419, "u"],
  ["NumpadDown", 57420, "u"],
  ["NumpadPageUp", 57421, "u"],
  ["NumpadPageDown", 57422, "u"],
  ["NumpadHome", 57423, "u"],
  ["NumpadEnd", 57424, "u"],
  ["NumpadInsert", 57425, "u"],
  ["NumpadDelete", 57426, "u"],
  ["NumpadBegin", 57427, "u"],
  ["ShiftLeft", 57441, "u", true],
  ["ShiftRight", 57447, "u", true],
  ["ControlLeft", 57442, "u", true],
  ["ControlRight", 57448, "u", true],
  ["MetaLeft", 57444, "u", true],
  ["MetaRight", 57450, "u", true],
  ["AltLeft", 57443, "u", true],
  ["AltRight", 57449, "u", true],
];

/** Kitty functional keys keyed by W3C code. */
export const KITTY_KEYS: ReadonlyMap<string, KittyKeyEntry> = new Map(
  KITTY_RAW.map(([code, value, final, modifier]) => [
    code,
    { code: value, final, modifier: modifier === true },
  ]),
);

const LAYOUT_CODEPOINTS: Readonly<Record<string, string>> = {
  Semicolon: ";",
  Space: " ",
  Quote: "'",
  Comma: ",",
  Backquote: "`",
  Period: ".",
  Slash: "/",
  Minus: "-",
  Equal: "=",
  BracketLeft: "[",
  BracketRight: "]",
  Backslash: "\\",
  Tab: "\t",
  NumpadDecimal: ".",
  NumpadDivide: "/",
  NumpadMultiply: "*",
  NumpadSubtract: "-",
  NumpadAdd: "+",
  NumpadEqual: "=",
};

/** Ghostty `Key.codepoint()`: the base-layout codepoint of a physical key, or undefined when it has none. */
export function keyCodepoint(code: string): number | undefined {
  const symbol = LAYOUT_CODEPOINTS[code];
  if (symbol !== undefined) return symbol.charCodeAt(0);
  const letter = /^Key([A-Z])$/.exec(code)?.[1];
  if (letter) return letter.toLowerCase().charCodeAt(0);
  const digit = /^(?:Digit|Numpad)([0-9])$/.exec(code)?.[1];
  return digit === undefined ? undefined : digit.charCodeAt(0);
}
