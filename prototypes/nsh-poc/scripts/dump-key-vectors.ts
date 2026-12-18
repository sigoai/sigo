// PROTOTYPE (SIGO-1041): dump the production TS key encoder's output (byte-identical to libghostty's wasm
// encoder per packages/terminal-vt/src/input-parity.test.ts) over the kitty + legacy matrix, so the native
// FFI encoder in crates/sigo-vt can be diffed against it (tests/kitty_parity.rs).
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { keyEncoder, usCodepoint, type KeyModes } from "../../../packages/terminal-vt/src/input.ts";

const out = process.argv[2] ?? "target/kitty";
const src = readFileSync(new URL("../../../packages/terminal-vt/src/wasm-input.ts", import.meta.url), "utf8");
const listSrc = src.split("const KEY_CODES: readonly string[] = [")[1]!.split("];")[0]!;
const ALL_CODES = [...listSrc.matchAll(/"([A-Za-z0-9]+)"/g)].map((m) => m[1]!);
const ID = new Map(ALL_CODES.map((c, i) => [c, i + 1]));
const CODES = [
  ...Array.from({ length: 26 }, (_, i) => `Key${String.fromCharCode(65 + i)}`),
  ...Array.from({ length: 10 }, (_, i) => `Digit${i}`),
  ...Array.from({ length: 12 }, (_, i) => `F${i + 1}`),
  "Backquote", "Backslash", "BracketLeft", "BracketRight", "Comma", "Equal", "Minus", "Period", "Quote",
  "Semicolon", "Slash", "Space", "Tab", "Enter", "Backspace", "Escape", "Delete", "Insert", "Home", "End",
  "PageUp", "PageDown", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Numpad0", "NumpadEnter",
  "NumpadAdd", "ShiftLeft", "ControlLeft", "AltLeft", "MetaLeft", "CapsLock", "NotARealKey",
];
const TEXTS = ["", "a", "A", "1", "!", " ", "/", "你", "😀", "é", "\r", "\t", "\x7f", "\x1b"];
const ACTIONS = ["press", "repeat", "release"] as const;
const MODS = Array.from({ length: 16 }, (_, i) => i);
const MODES: KeyModes[] = [
  ...Array.from({ length: 31 }, (_, i) => ({ cursorKeys: false, keypad: false, kittyFlags: i + 1 })),
  ...Array.from({ length: 8 }, (_, b) => ({
    cursorKeys: (b & 1) !== 0, keypad: (b & 2) !== 0, kittyFlags: 0, modifyOtherKeys2: (b & 4) !== 0,
  })),
];
const lines: string[] = [];
for (const mode of MODES)
  for (const code of CODES)
    for (const action of ACTIONS)
      for (const mods of MODS)
        for (const text of TEXTS)
          lines.push(Buffer.from(keyEncoder.encode({ action, code, mods, text }, mode)).toString("hex"));
writeFileSync(join(out, "vectors.txt"), lines.join("\n"));
writeFileSync(
  join(out, "matrix.json"),
  JSON.stringify({
    keys: CODES.map((code) => ({ code, id: ID.get(code) ?? 0, unshifted: usCodepoint(code) })),
    texts: TEXTS,
    actions: [1, 2, 0],
    mods: MODS,
    modes: MODES.map((m) => ({
      cursorKeys: m.cursorKeys, keypad: m.keypad, kittyFlags: m.kittyFlags, modifyOtherKeys2: m.modifyOtherKeys2 ?? false,
      altEscPrefix: m.altEscPrefix !== false, backarrow: m.backarrow ?? false,
      ignoreKeypadWithNumlock: m.ignoreKeypadWithNumlock !== false,
    })),
  }),
);
console.log(`wrote ${lines.length} vectors`);
