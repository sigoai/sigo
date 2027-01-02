import { expect, test } from "vitest";

import {
  isDesktopMacBrowser,
  webShortcutImpact,
  webShortcutImpacts,
} from "./web-shortcut-impact.ts";

const base = { host: "web", platform: "macos", apple: true } as const;
const press = {
  key: "f",
  code: "KeyF",
  metaKey: true,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
};

test("lists known overrides per browser without guessing for unknown browsers", () => {
  expect(webShortcutImpact({ ...base, browser: "chromium" }, press, true)).toBe(
    "browser Find in page",
  );
  expect(
    webShortcutImpact({ ...base, browser: "firefox" }, { ...press, key: "j", code: "KeyJ" }, true),
  ).toBe("browser Downloads");
  expect(
    webShortcutImpact({ ...base, browser: "chromium" }, { ...press, key: "j", code: "KeyJ" }, true),
  ).toBeUndefined();
  expect(
    webShortcutImpact(
      { ...base, browser: "safari" },
      { ...press, key: "D", code: "KeyD", shiftKey: true },
      true,
    ),
  ).toBe("add to Reading List");
  expect(webShortcutImpacts({ ...base, browser: "other" }, true)).toEqual([]);
  expect(
    webShortcutImpacts(
      { host: "web", platform: "windows", apple: false, browser: "chromium" },
      false,
    ).map(({ chord, browserAction }) => [chord, browserAction]),
  ).toEqual([
    ["Ctrl+F", "browser Find in page"],
    ["Ctrl+Shift+O", "browser Bookmark Manager"],
    ["Ctrl+Shift+E", "sidebar search in Edge"],
    ["Ctrl+Shift+K", "duplicate tab in Edge"],
  ]);
});

test("移动 Apple 身份和伪装 Mac 的触屏设备不推断桌面浏览器行为", () => {
  const mobile = { ...base, platform: "other", browser: "safari" } as const;
  expect(isDesktopMacBrowser(mobile, "iPad", 5)).toBe(false);
  expect(webShortcutImpacts(mobile, false)).toEqual([]);
  expect(isDesktopMacBrowser(base, "MacIntel", 5)).toBe(false);
  expect(webShortcutImpacts({ ...base, browser: "safari" }, false)).toEqual([]);
  expect(isDesktopMacBrowser(base, "MacIntel", 0)).toBe(true);
});
