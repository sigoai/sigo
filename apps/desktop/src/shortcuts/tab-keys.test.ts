import { expect, test } from "nsh/test";

import {
  buildNshKeymapSpecs,
  DEFAULT_DESKTOP_KEYBOARD_PREFERENCES,
  type NshKeymapSpec,
  resolveDesktopBindings,
} from "./nsh-keymap.ts";
import { tabKeyAt, tabKeysOf } from "./tab-keys.ts";

const defaults = tabKeysOf(
  buildNshKeymapSpecs(resolveDesktopBindings(DEFAULT_DESKTOP_KEYBOARD_PREFERENCES)),
);
const keysOf = (count: number) =>
  Array.from({ length: count }, (_, index) => tabKeyAt(defaults, index, count));

test("9 goes to the last tab, and the ones before it past the eighth have no key", () => {
  expect(keysOf(3)).toEqual(["1", "2", "3"]);
  expect(keysOf(8)).toEqual(["1", "2", "3", "4", "5", "6", "7", "8"]);
  expect(keysOf(9)).toEqual(["1", "2", "3", "4", "5", "6", "7", "8", "9"]);
  expect(keysOf(11)).toEqual(["1", "2", "3", "4", "5", "6", "7", "8", null, null, "9"]);
  expect(tabKeyAt(defaults, -1, 0)).toBe(null);
});

test("a changed shortcut shows its own key, and one that needs more than Command shows none", () => {
  const spec = (action: NshKeymapSpec["action"], keystroke: string): NshKeymapSpec => ({
    action,
    keystroke,
    when: "always",
    repeat: false,
    scope: "workbench",
    label: "",
  });
  const keys = tabKeysOf([
    spec("select-tab-1", "cmd+j"),
    spec("select-tab-2", "alt+cmd+2"),
    spec("select-tab-3", "cmd+f3"),
  ]);
  expect(tabKeyAt(keys, 0, 4)).toBe("J");
  expect(tabKeyAt(keys, 1, 4)).toBe(null);
  expect(tabKeyAt(keys, 2, 4)).toBe(null);
  expect(tabKeyAt(keys, 3, 4)).toBe(null);
});
