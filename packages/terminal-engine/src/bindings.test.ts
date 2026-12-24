import { readFileSync } from "node:fs";

import { beforeAll, expect, it } from "vitest";

import init, { TerminalMachine } from "../wasm/sigo_web_bindings.js";

// The machine's rules are tested in Rust; these tests cover the translation to JavaScript.
beforeAll(async () => {
  await init({
    module_or_path: readFileSync(new URL("../wasm/sigo_web_bindings_bg.wasm", import.meta.url)),
  });
});

const encode = (text: string) => new TextEncoder().encode(text);

it("takes control and numbers input from mount to keystroke", () => {
  const machine = new TerminalMachine();
  expect(machine.state).toEqual({ kind: "unmounted" });
  expect(machine.mount(true, true)).toEqual([{ kind: "mount", visible: true }]);
  machine.resized(80, 24, 10, 20);
  const take = machine.mounted().find((action) => action.kind === "take");
  expect(take).toMatchObject({ cols: 80, rows: 24, resume: false });

  machine.control(7, take?.takeId ?? 0, "taken", 80, 24, "self");
  expect(machine.state).toEqual({ kind: "controlled", epoch: 7 });
  const [first] = machine.input(encode("\u4e2d"));
  const [second] = machine.input(encode("a"));
  expect(first).toMatchObject({ kind: "input", epoch: 7, data: encode("\u4e2d") });
  expect(second).toMatchObject({ kind: "input", epoch: 7, data: encode("a") });
  const seqs = [first, second].map((action) => (action?.kind === "input" ? action.seq : undefined));
  expect(seqs).toEqual([1, 2]);
  machine.free();
});

it("only observes without autoTake, and names the device in control", () => {
  const machine = new TerminalMachine();
  machine.mount(true, false);
  machine.resized(80, 24, 10, 20);
  expect(machine.mounted().filter((action) => action.kind === "take")).toEqual([]);
  machine.control(3, 0, "none", 0, 0, "other", "Phone");
  expect(machine.state).toEqual({ kind: "observing", holder: "Phone" });
  expect(machine.pointerInput(encode("\x1b[<64;1;1M"))).toEqual([]);
  expect(machine.state).toEqual({ kind: "observing", holder: "Phone" });
  machine.free();
});

it("corrects a stated grid, and resumes after the Host daemon stopped", () => {
  const machine = new TerminalMachine();
  machine.mount(true, true);
  machine.resized(80, 24, 10, 20);
  machine.mounted();
  expect(machine.control(7, 1, "taken", 200, 120, "self")).toContainEqual({
    kind: "resize",
    epoch: 7,
    seq: 1,
    cols: 80,
    rows: 24,
  });
  machine.unmounted("service_lost");
  machine.remount();
  expect(machine.mounted()).toContainEqual(expect.objectContaining({ kind: "take", resume: true }));
  machine.free();
});

it("reclaims a size another viewer changed only when the user types", () => {
  const machine = new TerminalMachine();
  machine.mount(true, true);
  machine.resized(80, 24, 10, 20);
  machine.mounted();
  machine.control(7, 1, "taken", 80, 24, "self");
  expect(machine.ptyMoved(0, 200, 120)).toEqual([]);
  expect(machine.input(encode("a"))).toEqual([
    { kind: "resize", epoch: 7, seq: 1, cols: 80, rows: 24 },
    expect.objectContaining({ kind: "input" }),
  ]);
  machine.free();
});
