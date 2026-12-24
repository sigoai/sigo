import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { expect } from "@playwright/test";

import type { startCore } from "./core-fixture.ts";

// A program for the specs of the Web terminal that shows what reached it.

/** Logs input to `argv[1]` and the terminal size to `.size`, counts size changes in `.winches`, and prints what a test adds to `.print`. */
const PROGRAM = `
import os, select, signal, sys, tty
log = sys.argv[1]
def resized(*_):
    with open(log + ".winches", "a") as out: out.write("w")
signal.signal(signal.SIGWINCH, resized)
tty.setraw(0)
os.write(1, b"READY ")
size = None
printed = 0
while True:
    current = os.get_terminal_size(0)
    if current != size:
        size = current
        with open(log + ".size", "w") as out: out.write(f"{size.columns}x{size.lines}")
    if os.path.exists(log + ".print"):
        with open(log + ".print", "rb") as source:
            source.seek(printed)
            data = source.read()
        printed += len(data)
        if data: os.write(1, data)
    if select.select([0], [], [], 0.02)[0]:
        with open(log, "ab") as out: out.write(os.read(0, 65536))
`;

let programs = 0;

/** Starts the logging program in its own terminal of a real core. Its files are in `root`. */
export function startProgram(core: Awaited<ReturnType<typeof startCore>>, root: string) {
  if (!core.runChild) throw new Error("The real core starts terminals.");
  programs += 1;
  const log = join(root, `input-${programs}`);
  const address = core.runChild(null, `input-${programs}`, ["python3", "-c", PROGRAM, log]);
  const read = (path: string) => (existsSync(path) ? readFileSync(path) : Buffer.alloc(0));
  let seen = 0;
  return {
    address,
    /** How often its terminal changed size. */
    winches: () => read(`${log}.winches`).length,
    size: () => read(`${log}.size`).toString(),
    received: () => read(log),
    print: (text: string) => appendFileSync(`${log}.print`, text),
    /** The bytes since the last call must become exactly `expected`. */
    async expectNew(expected: string) {
      const bytes = () => read(log).subarray(seen).toString("latin1");
      const wanted = Buffer.from(expected).toString("latin1");
      await expect.poll(bytes).toBe(wanted);
      seen += wanted.length;
    },
  };
}
