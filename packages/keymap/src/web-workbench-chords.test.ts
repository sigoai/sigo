import { expect, test } from "vitest";

import {
  isWebHostKey,
  matchWebShortcut,
  resolveShortcutBindings,
  shortcutChordLabel,
  webShortcutChord,
  type ShortcutId,
  type WebKeyboardHost,
} from "./index.ts";

interface Row {
  readonly id: ShortcutId;
  readonly mac: string;
  readonly pc: string;
  readonly code: string;
  /** What a US keyboard delivers with the modifiers of each platform. */
  readonly keys: readonly [mac: string, pc: string];
}

const mac = { metaKey: true, altKey: true, ctrlKey: false, shiftKey: false };
const macPane = { ...mac, altKey: false, ctrlKey: true };
const pc = { metaKey: false, altKey: false, ctrlKey: true, shiftKey: true };

const ROWS: readonly Row[] = [
  { id: "new-tab", mac: "⌥⌘T", pc: "Ctrl+Shift+H", code: "KeyT", keys: ["†", "H"] },
  { id: "close-pane", mac: "⌥⌘X", pc: "Ctrl+Shift+Backspace", code: "KeyX", keys: ["≈", ""] },
  { id: "select-tab-1", mac: "⌥⌘1", pc: "Ctrl+Shift+1", code: "Digit1", keys: ["¡", "!"] },
  { id: "select-tab-8", mac: "⌥⌘8", pc: "Ctrl+Shift+8", code: "Digit8", keys: ["•", "*"] },
  { id: "select-last-tab", mac: "⌥⌘9", pc: "Ctrl+Shift+9", code: "Digit9", keys: ["ª", "("] },
  {
    id: "focus-pane-left",
    mac: "⌃⌘←",
    pc: "Ctrl+Shift+Left",
    code: "ArrowLeft",
    keys: ["ArrowLeft", "ArrowLeft"],
  },
  {
    id: "focus-pane-down",
    mac: "⌃⌘↓",
    pc: "Ctrl+Shift+Down",
    code: "ArrowDown",
    keys: ["ArrowDown", "ArrowDown"],
  },
];

test.each(ROWS)("$id has a Web key on each platform", ({ id, mac: apple, pc: other }) => {
  expect(shortcutChordLabel(webShortcutChord(id, true, "chromium") ?? "", "macos")).toBe(apple);
  expect(shortcutChordLabel(webShortcutChord(id, false, "chromium") ?? "", "windows")).toBe(other);
});

test.each(ROWS)("$id runs from the key that macOS delivers", ({ id, code, keys }) => {
  const press = { ...(code.startsWith("Arrow") ? macPane : mac), code, key: keys[0] };
  expect(matchWebShortcut(press, true)).toBe(id);
  expect(matchWebShortcut({ ...press, shiftKey: true }, true)).toBeUndefined();
  expect(matchWebShortcut(press, false)).toBeUndefined();
});

test("Windows and Linux run the same commands with Ctrl+Shift", () => {
  const run = (code: string, key: string, browser?: WebKeyboardHost["browser"]) =>
    matchWebShortcut({ ...pc, code, key }, false, undefined, browser);
  expect(run("KeyH", "H")).toBe("new-tab");
  expect(run("Backspace", "Backspace")).toBe("close-pane");
  expect(run("Digit1", "!")).toBe("select-tab-1");
  // The top row of an AZERTY keyboard has its digits on Shift.
  expect(run("Digit2", "2")).toBe("select-tab-2");
  expect(run("Digit9", "(")).toBe("select-last-tab");
  expect(run("ArrowRight", "ArrowRight")).toBe("focus-pane-right");
  expect(run("Digit0", ")")).toBeUndefined();
  expect(
    matchWebShortcut({ ...pc, shiftKey: false, code: "ArrowRight", key: "ArrowRight" }, false),
  ).toBeUndefined();
});

test("no default takes a key that a browser keeps", () => {
  const hosts: readonly WebKeyboardHost[] = [
    { browser: "chromium", platform: "macos" },
    { browser: "firefox", platform: "macos" },
    { browser: "chromium", platform: "windows" },
    { browser: "firefox", platform: "windows" },
    { browser: "chromium", platform: "linux" },
    { browser: "firefox", platform: "linux" },
  ];
  for (const host of hosts) {
    const apple = host.platform === "macos";
    for (const { id, code, keys } of ROWS) {
      if (!webShortcutChord(id, apple, host.browser)) continue;
      const press = apple
        ? { ...(code.startsWith("Arrow") ? macPane : mac), code, key: keys[0] }
        : id === "new-tab"
          ? { ...pc, code: "KeyH", key: "H" }
          : id === "close-pane"
            ? { ...pc, code: "Backspace", key: "Backspace" }
            : { ...pc, code, key: keys[1] };
      expect([host, id, isWebHostKey(press, apple, host)]).toEqual([host, id, false]);
      expect(matchWebShortcut(press, apple, undefined, host.browser)).toBe(id);
    }
  }
  // Firefox opens its history with this key.
  expect(webShortcutChord("new-tab", false, "firefox")).toBeUndefined();
  expect(
    matchWebShortcut({ ...pc, code: "KeyH", key: "H" }, false, undefined, "firefox"),
  ).toBeUndefined();
  for (const id of ["previous-tab", "next-tab", "close-tab"] as const) {
    expect(webShortcutChord(id, true)).toBeUndefined();
    expect(webShortcutChord(id, false)).toBeUndefined();
  }
});

test("a letter of the person does not clash with the digit row, the same digit does", () => {
  const environment = {
    host: "web",
    platform: "windows",
    browser: "chromium",
    layout: new Map([
      ["Digit1", "1"],
      ["KeyY", "y"],
    ]),
  } as const;
  const resolve = (key: string) =>
    resolveShortcutBindings(
      environment,
      ["select-tab-1", "next-tab"],
      [
        {
          action: "next-tab",
          scope: "terminal",
          kind: "bind",
          trigger: { kind: "character", key, modifiers: ["Control", "Shift"] },
        },
      ],
    ).issues;
  expect(resolve("y").size).toBe(0);
  expect(resolve("!").get("next-tab")?.conflicts).toEqual(["select-tab-1"]);
});
