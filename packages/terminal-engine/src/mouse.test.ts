import { readFileSync } from "node:fs";

import { beforeAll, expect, it } from "vitest";

import { createVtRuntime, type MouseAction, type VtRuntime } from "./parser.ts";

interface Vectors {
  readonly program: string;
  /** Action, button, modifiers, position in device pixels, and the bytes in hex. */
  readonly events: readonly (readonly [MouseAction, number, number, number, number, string])[];
}

// Written by crates/sigo-vt/tests/mouse_vectors.rs from the native encoder that Desktop uses.
const vectors = JSON.parse(
  readFileSync(
    new URL("../../../crates/sigo-vt/tests/fixtures/mouse-events.json", import.meta.url),
    "utf8",
  ),
) as Vectors[];

let runtime: VtRuntime;
beforeAll(async () => {
  runtime = await createVtRuntime(
    await WebAssembly.compile(readFileSync(new URL("../wasm/ghostty-vt.wasm", import.meta.url))),
  );
});

const text = (value: string) => new TextEncoder().encode(value);

it.each(vectors)("gives the bytes Desktop gives after $program", ({ program, events }) => {
  const terminal = runtime.createTerminal(300, 240);
  terminal.setCellSize(9, 20);
  terminal.write(text(program));
  const actual = events.map(([action, button, mods, x, y]) => [
    action,
    button,
    mods,
    x,
    y,
    Buffer.from(terminal.encodeMouse({ action, button, mods, x, y })).toString("hex"),
  ]);
  expect(actual).toEqual(events);
  terminal.free();
});
