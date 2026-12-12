import { matchEffectiveShortcut } from "@sigo/keymap";
import { afterEach, expect, test, vi } from "vitest";

import { createShortcutConfiguration } from "../workbench/shortcut-configuration.ts";
import { webShortcutImpact } from "./web-shortcut-impact.ts";

const FIREFOX_LINUX = "Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0";
const CHROME_LINUX =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";
const ctrlShiftK = {
  key: "K",
  code: "KeyK",
  ctrlKey: true,
  shiftKey: true,
  altKey: false,
  metaKey: false,
};

afterEach(() => vi.restoreAllMocks());

function settingsIn(userAgent: string) {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(userAgent);
  return createShortcutConfiguration(false, [], []);
}

test("Firefox Settings never shows Ctrl+Shift+K as Sigo's root search; Chromium does", () => {
  const firefox = settingsIn(FIREFOX_LINUX);
  expect(firefox.labels("command-palette")).toEqual([]);
  expect(
    matchEffectiveShortcut(
      firefox.effective,
      firefox.environment,
      "terminal",
      ctrlShiftK,
      () => true,
    ),
  ).toBeUndefined();
  expect(webShortcutImpact(firefox.environment, ctrlShiftK, false)).toBeUndefined();

  const chrome = settingsIn(CHROME_LINUX);
  expect(chrome.labels("command-palette")).toEqual(["Ctrl+Shift+K"]);
  expect(
    matchEffectiveShortcut(
      chrome.effective,
      chrome.environment,
      "terminal",
      ctrlShiftK,
      () => true,
    ),
  ).toBe("command-palette");
});
