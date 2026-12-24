import { readFileSync } from "node:fs";

import { beforeAll, expect, it } from "vitest";

import { createVtRuntime, type VtRuntime } from "./parser.ts";

interface Vectors {
  readonly program: string;
  /** Key, US code point, modifiers, repeat, text, and the bytes in hex. */
  readonly keys: readonly (readonly [number, number, number, boolean, string, string])[];
}

// Written by crates/sigo-vt/tests/typed_key_vectors.rs from the native encoder that Desktop uses.
const vectors = JSON.parse(
  readFileSync(
    new URL("../../../crates/sigo-vt/tests/fixtures/typed-keys.json", import.meta.url),
    "utf8",
  ),
) as Vectors[];

let runtime: VtRuntime;
beforeAll(async () => {
  runtime = await createVtRuntime(
    await WebAssembly.compile(readFileSync(new URL("../wasm/ghostty-vt.wasm", import.meta.url))),
  );
});

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");

it.each(vectors)("gives the bytes Desktop gives after $program", ({ program, keys }) => {
  const terminal = runtime.createTerminal(80, 24);
  terminal.write(new TextEncoder().encode(program));
  const actual = keys.map(([key, codepoint, mods, repeat, text]) => [
    key,
    codepoint,
    mods,
    repeat,
    text,
    hex(terminal.encodeKey({ key, codepoint, mods, repeat, text })),
  ]);
  expect(actual).toEqual(keys);
  terminal.free();
});

it("reads the program's current input modes before any capture", () => {
  const terminal = runtime.createTerminal(80, 24);
  const write = (text: string) => terminal.write(new TextEncoder().encode(text));
  expect(terminal.inputModes()).toEqual({ bracketedPaste: false, kittyFlags: 0 });
  write("\x1b[?2004h\x1b[>5u");
  expect(terminal.inputModes()).toEqual({ bracketedPaste: true, kittyFlags: 5 });
  write("\x1b[?2004l\x1b[<u");
  expect(terminal.inputModes()).toEqual({ bracketedPaste: false, kittyFlags: 0 });
  terminal.free();
});
