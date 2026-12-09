import { beforeAll, describe, expect, it } from "vitest";

import { keyEncoder, mouseEncoder, type KeyInput, type KeyModes } from "./input.ts";
import type { MouseInput, MouseModes } from "./mouse.ts";
import { loadVtModule, vtWasmPath } from "./node.ts";
import { createWasmInputEncoders, type WasmInputEncoders } from "./wasm-input.ts";

// Differential matrix (ADR-0047 decision 5): the pure TypeScript encoders must emit byte-identical output to libghostty-vt's own
// wasm encoders, which stay in the package only as this oracle. Expected bytes come from the wasm build, not from the TS code.
const available = vtWasmPath() !== undefined || process.env.CI !== undefined;
let wasm: WasmInputEncoders;

const KEY_CODES = [
  ...Array.from({ length: 26 }, (_, index) => `Key${String.fromCharCode(65 + index)}`),
  ...Array.from({ length: 10 }, (_, index) => `Digit${index}`),
  ...Array.from({ length: 10 }, (_, index) => `Numpad${index}`),
  ...Array.from({ length: 25 }, (_, index) => `F${index + 1}`),
  "Backquote",
  "Backslash",
  "BracketLeft",
  "BracketRight",
  "Comma",
  "Equal",
  "IntlBackslash",
  "Minus",
  "Period",
  "Quote",
  "Semicolon",
  "Slash",
  "Space",
  "Tab",
  "Enter",
  "Backspace",
  "Escape",
  "Delete",
  "Insert",
  "Home",
  "End",
  "PageUp",
  "PageDown",
  "Help",
  "ContextMenu",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "NumpadAdd",
  "NumpadSubtract",
  "NumpadMultiply",
  "NumpadDivide",
  "NumpadDecimal",
  "NumpadEnter",
  "NumpadEqual",
  "NumpadSeparator",
  "NumpadComma",
  "NumpadUp",
  "NumpadDown",
  "NumpadLeft",
  "NumpadRight",
  "NumpadBegin",
  "NumpadHome",
  "NumpadEnd",
  "NumpadInsert",
  "NumpadDelete",
  "NumpadPageUp",
  "NumpadPageDown",
  "NumLock",
  "CapsLock",
  "ScrollLock",
  "PrintScreen",
  "Pause",
  "ShiftLeft",
  "ShiftRight",
  "ControlLeft",
  "ControlRight",
  "AltLeft",
  "AltRight",
  "MetaLeft",
  "MetaRight",
  "MediaPlayPause",
  "Unidentified",
  "NotARealKey",
];

// Printable ASCII, shifted punctuation, CJK, emoji, combining sequence, and control characters some platforms report as text.
const TEXTS = [
  "",
  "a",
  "A",
  "1",
  "!",
  "@",
  " ",
  "/",
  "~",
  "你",
  "😀",
  "é",
  "\r",
  "\t",
  "\x7f",
  "\x1b",
  "\b",
];
const ACTIONS = ["press", "repeat", "release"] as const;

const LEGACY_MODES: readonly KeyModes[] = (() => {
  const modes: KeyModes[] = [];
  for (let bits = 0; bits < 1 << 6; bits += 1)
    modes.push({
      cursorKeys: (bits & 1) !== 0,
      keypad: (bits & 2) !== 0,
      kittyFlags: 0,
      modifyOtherKeys2: (bits & 4) !== 0,
      altEscPrefix: (bits & 8) === 0,
      backarrow: (bits & 16) !== 0,
      ignoreKeypadWithNumlock: (bits & 32) === 0,
    });
  return modes;
})();

const KITTY_MODES: readonly KeyModes[] = Array.from({ length: 31 }, (_, index) => ({
  cursorKeys: false,
  keypad: false,
  kittyFlags: index + 1,
}));

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");

/** Run every input through both encoders; returns the first mismatches (empty when byte-identical). */
function keyMismatches(inputs: Iterable<KeyInput>, modes: readonly KeyModes[]) {
  const failures: { input: KeyInput; modes: KeyModes; wasm: string; ts: string }[] = [];
  let compared = 0;
  for (const input of inputs)
    for (const mode of modes) {
      compared += 1;
      const expected = hex(wasm.keys.encode(input, mode));
      const actual = hex(keyEncoder.encode(input, mode));
      if (expected !== actual && failures.length < 10)
        failures.push({ input, modes: mode, wasm: expected, ts: actual });
    }
  return { failures, compared };
}

function* keyInputs(
  mods: readonly number[],
  texts: readonly string[] = TEXTS,
): Generator<KeyInput> {
  for (const code of KEY_CODES)
    for (const action of ACTIONS)
      for (const mod of mods) for (const text of texts) yield { action, code, mods: mod, text };
}

const ALL_MODS = Array.from({ length: 64 }, (_, index) => index);
const BINDING_MODS = Array.from({ length: 16 }, (_, index) => index);

describe.skipIf(!available)("pure TypeScript input encoder parity with the wasm encoder", () => {
  beforeAll(async () => {
    wasm = await createWasmInputEncoders(await loadVtModule());
  });

  it("legacy, DECCKM, DECNKM, DECBKM, DEC 1035/1036, and modifyOtherKeys 2 over every key, modifier, and text", () => {
    const { failures, compared } = keyMismatches(keyInputs(BINDING_MODS), LEGACY_MODES);
    expect(failures).toEqual([]);
    expect(compared).toBeGreaterThan(5_000_000);
  });

  it("every kitty keyboard flag combination over every key, modifier, and text", () => {
    const { failures } = keyMismatches(keyInputs(BINDING_MODS), KITTY_MODES);
    expect(failures).toEqual([]);
  });

  it("CapsLock and NumLock modifier bits in legacy and kitty encodings", () => {
    const modes = [LEGACY_MODES[0], LEGACY_MODES[2], KITTY_MODES[0], KITTY_MODES[30]].filter(
      (mode): mode is KeyModes => mode !== undefined,
    );
    const { failures } = keyMismatches(keyInputs(ALL_MODS, ["", "a", "A", "你"]), modes);
    expect(failures).toEqual([]);
  });

  it("explicit unshifted codepoints (non-US layouts) and invalid scalar values", () => {
    const inputs: KeyInput[] = [];
    for (const unshifted of [0x441, 0x5d0, 0x61, 0x41, 0xe9, 0x1f600, 0xd800])
      for (const code of ["KeyC", "KeyA", "Digit1", "BracketLeft", "Space", "NotARealKey"])
        for (const mods of BINDING_MODS)
          for (const text of ["", "c", "с", "א"])
            inputs.push({ action: "press", code, mods, text, unshifted });
    const { failures } = keyMismatches(inputs, [...LEGACY_MODES, ...KITTY_MODES]);
    expect(failures).toEqual([]);
  });
});

const TRACKINGS = ["none", "x10", "normal", "button", "any"] as const;
const FORMATS = ["x10", "utf8", "sgr", "urxvt", "sgrPixels"] as const;
const BUTTONS = [undefined, "left", "middle", "right", "wheelUp", "wheelDown"] as const;
const MOUSE_ACTIONS = ["press", "release", "motion"] as const;
// CSS pixel positions: inside, on cell edges, fractional, negative, past the right/bottom edge, and far out for X10 limits.
const POSITIONS = [
  0, 0.4, 1, 7.5, 8, 15.99, 16, 100.5, 639, 640, 641, 1785, 1800, 1801.2, -1, -0.5, 99_999,
];
const CELLS = [
  [8, 16],
  [7.6, 15.4],
  [0.4, 0.2],
  [Number.NaN, 16],
] as const;
const GRIDS = [
  [80, 24],
  [250, 300],
  [0, 0],
] as const;

describe.skipIf(!available)("pure TypeScript mouse encoder parity with the wasm encoder", () => {
  beforeAll(async () => {
    wasm = await createWasmInputEncoders(await loadVtModule());
  });

  it("every tracking mode, format, button, action, modifier, position, and cell size", () => {
    const failures: { input: MouseInput; modes: MouseModes; wasm: string; ts: string }[] = [];
    let compared = 0;
    for (const tracking of TRACKINGS)
      for (const format of FORMATS)
        for (const [cols, rows] of GRIDS)
          for (const [cellWidth, cellHeight] of CELLS)
            for (const button of BUTTONS)
              for (const action of MOUSE_ACTIONS)
                for (let mods = 0; mods < 16; mods += 1)
                  for (const x of POSITIONS)
                    for (const y of [0, 17.25, -3, 1800.5]) {
                      const modes: MouseModes = { tracking, format, cols, rows };
                      const input: MouseInput = {
                        action,
                        button,
                        mods,
                        x,
                        y,
                        cellWidth,
                        cellHeight,
                      };
                      compared += 1;
                      const expected = hex(wasm.mouse.encode(input, modes));
                      const actual = hex(mouseEncoder.encode(input, modes));
                      if (expected !== actual && failures.length < 10)
                        failures.push({ input, modes, wasm: expected, ts: actual });
                    }
    expect(failures).toEqual([]);
    expect(compared).toBeGreaterThan(1_000_000);
  });
});
