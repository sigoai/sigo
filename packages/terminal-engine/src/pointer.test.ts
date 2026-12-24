import { readFileSync } from "node:fs";

import { INFO } from "@sigo/terminal-vt/layout";
import { afterEach, beforeAll, beforeEach, expect, it } from "vitest";

import init, {
  PointerRules,
  SearchMatches,
  TerminalSelection,
  linkAt,
} from "../wasm/sigo_web_bindings.js";
import { createVtRuntime, type VtRuntime, type VtTerminal } from "./parser.ts";

// The rules are tested in Rust; these tests cover the way from the parser's rows to JavaScript.
let runtime: VtRuntime;
let terminal: VtTerminal;
beforeAll(async () => {
  const wasm = (name: string) => readFileSync(new URL(`../wasm/${name}`, import.meta.url));
  await init({ module_or_path: wasm("sigo_web_bindings_bg.wasm") });
  runtime = await createVtRuntime(await WebAssembly.compile(wasm("ghostty-vt.wasm")));
});
beforeEach(() => {
  terminal = runtime.createTerminal(8, 6);
});
afterEach(() => terminal.free());

const write = (text: string) => terminal.write(new TextEncoder().encode(text));

it("selects words and lines across wraps, with wide characters", () => {
  // "1234567" leaves one column, where the next character does not fit.
  write("run abcdefghijklmn end\r\n1234567\u4e2d\u6587 x");
  const { cells, extras } = terminal.takeScreen(true);
  const selection = new TerminalSelection();
  const select = (unit: "word" | "line", row: number, col: number) => {
    // Rows count from 100 here, as after older lines were dropped.
    selection.selectAround(unit, 100 + row, col, 100, 8, cells, extras);
    expect(selection.finish()).toBe(true);
    return selection.text(100, 8, cells, extras);
  };
  expect(select("word", 1, 3)).toBe("abcdefghijklmn");
  expect(selection.rows()).toEqual(Uint32Array.of(100, 102));
  expect(selection.visible(101, 6, 8)).toEqual(Uint16Array.of(0, 0, 1, 1, 0));
  expect(select("line", 2, 0)).toBe("run abcdefghijklmn end");
  expect(select("word", 4, 1)).toBe("\u4e2d\u6587");
  expect(select("line", 4, 0)).toBe("1234567\u4e2d\u6587 x");

  selection.begin(103, 6, false);
  selection.extend(104, 1);
  expect(selection.finish()).toBe(true);
  expect(selection.text(100, 8, cells, extras)).toBe("7\u4e2d");
  selection.begin(103, 6, false);
  expect(selection.finish()).toBe(false);
  expect(selection.rows()).toBeUndefined();
  selection.free();
});

it("finds web and mail links, and files with the folder they were printed in", () => {
  terminal.free();
  terminal = runtime.createTerminal(60, 4, undefined, true);
  const osc8 = (url: string) => `\x1b]8;;${url}\x1b\\here\x1b]8;;\x1b\\`;
  write(`see https://sigo.dev/a, ok\r\n${osc8("javascript:alert(1)")}\r\n`);
  write(`${osc8("mailto:a@sigo.dev")} src/main.rs:3\r\n`);
  write("\x1b]7;file://box/repo\x1b\\src/main.rs:3 /etc/hosts,");
  const { cells, extras } = terminal.takeScreen(true);
  const at = (row: number, col: number) =>
    linkAt(
      col,
      60,
      cells.subarray(row * 240, (row + 1) * 240),
      extras.subarray(row * 256, (row + 1) * 256),
    );
  expect(at(0, 10)).toEqual({
    target: { kind: "url", url: "https://sigo.dev/a" },
    startCol: 4,
    endCol: 21,
  });
  expect(at(0, 1)).toBeUndefined();
  expect(at(1, 1)).toBeUndefined();
  expect(at(2, 1)).toEqual({
    target: { kind: "url", url: "mailto:a@sigo.dev" },
    startCol: 0,
    endCol: 3,
  });
  // Nobody said which folder it is in.
  expect(at(2, 8)).toBeUndefined();
  expect(at(3, 2)).toEqual({
    target: {
      kind: "relative",
      value: "src/main.rs",
      rawValue: "src/main.rs:3",
      line: 3,
      directoryUri: "file://box/repo",
    },
    startCol: 0,
    endCol: 12,
  });
  expect(at(3, 16)).toMatchObject({ target: { kind: "path", value: "/etc/hosts" }, endCol: 23 });
});

it("routes the wheel and the mouse by what the program asked for", () => {
  const rules = new PointerRules();
  const program = (text: string, controlled = true) => {
    write(text);
    const { info } = terminal.takeScreen();
    const word = (slot: number) => info[slot] ?? 0;
    rules.setProgram(word(INFO.modes), word(INFO.altScreen) === 1, word(INFO.kitty), 80, 24);
    rules.setControlled(controlled);
  };
  const turn = (y: number, mods = 0) => rules.wheel(0, y, false, true, mods, 10, 20);
  program("");
  expect(turn(-40)).toEqual({ kind: "scroll" });
  expect(rules.mouse(0, 1, 0)).toBeUndefined();

  program("\x1b[?1000h\x1b[?1006h");
  expect(turn(-40)).toEqual({ kind: "buttons", data: Uint8Array.of(4, 4) });
  expect(turn(20)).toEqual({ kind: "buttons", data: Uint8Array.of(5) });
  expect(turn(5)).toEqual({ kind: "none" });
  expect(turn(-40, 1)).toEqual({ kind: "scroll" });
  expect(rules.mouse(0, 1, 0)).toBe(1);
  expect(rules.mouse(2, 0, 0)).toBe(1);
  expect(rules.mouse(1, 1, 0)).toBe(1);
  expect(rules.mouse(2, 0, 0)).toBe(0);
  expect(rules.mouse(0, 1, 1)).toBeUndefined();

  // Observing: the history scrolls, and the program gets no wheel.
  program("", false);
  expect(turn(-40)).toEqual({ kind: "scroll" });
  program("\x1b[?1000l\x1b[?1049h\x1b[?1h");
  expect(turn(40)).toEqual({ kind: "keys", data: new TextEncoder().encode("\x1bOB\x1bOB") });
  program("", false);
  expect(turn(40)).toEqual({ kind: "none" });
  rules.free();
});

it("keeps the active match when new output changes the matches", () => {
  const search = new SearchMatches();
  const matches = (...rows: number[]) => Uint32Array.from(rows.flatMap((row) => [row, 2, row, 6]));
  search.setQuery("error", false);
  expect(search.found(matches(9, 4, 7), 3)).toBe(4);
  expect(search.next()).toBe(7);
  search.refreshed(matches(12, 9, 7, 4), 4);
  expect([search.active, search.total]).toEqual([2, 4]);
  expect(search.visible(7, 3, 80)).toEqual(Uint16Array.of(0, 0, 2, 0, 6, 2, 2, 2, 6));
  expect(search.previous()).toBe(4);
  expect(search.visible(7, 3, 80)[0]).toBe(0xffff);
  search.free();
});
