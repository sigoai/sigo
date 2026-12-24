import { readFileSync } from "node:fs";

import { INFO } from "@sigo/terminal-vt/layout";
import { expect, it } from "vitest";

import { createVtRuntime, packedLines } from "./parser.ts";

it("counts the dropped history lines, so that a line can be found again", async () => {
  const runtime = await createVtRuntime(
    await WebAssembly.compile(readFileSync(new URL("../wasm/ghostty-vt.wasm", import.meta.url))),
  );
  const terminal = runtime.createTerminal(80, 24, 2000);
  let dropped = 0;
  const write = (text: string) => {
    dropped += terminal.writeCounting(new TextEncoder().encode(text));
  };
  const lines = (from: number, to: number) =>
    Array.from({ length: to - from }, (_, at) => `line ${from + at}\r\n`).join("");
  /** Lines are numbered from the first one ever written. */
  const lineAt = (line: number) => {
    const { cells, extras, cols, rows } = terminal.history(line - dropped, 1);
    return packedLines(cells, extras, cols, rows)[0];
  };

  // One line of history, which the alternate screen hides.
  write(lines(0, 24));
  expect(terminal.capture(true).info[INFO.scrollback]).toBe(1);
  write("\x1b[?1049h");
  write("\x1b[?1049l");
  write(lines(24, 1000));
  expect(dropped).toBe(0);
  for (let from = 1000; from < 6000; from += 500) write(lines(from, from + 500));
  expect(dropped).toBeGreaterThan(0);
  expect(lineAt(5500)).toBe("line 5500");

  // The alternate screen has no history, and gives the same one back.
  const before = dropped;
  write(`\x1b[?1049h${"full screen\r\n".repeat(50)}`);
  write("\x1b[?1049l");
  expect(dropped).toBe(before);
  expect(lineAt(5500)).toBe("line 5500");

  // One write longer than the whole history, then a program that clears the history.
  write(lines(6000, 20_000));
  expect(lineAt(19_000)).toBe("line 19000");
  const kept = terminal.capture(true).info[INFO.scrollback] ?? 0;
  const cleared = dropped + kept;
  write("\x1b[3J");
  expect(dropped).toBe(cleared);
  terminal.free();
});
