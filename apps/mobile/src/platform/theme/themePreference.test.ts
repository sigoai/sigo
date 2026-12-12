import assert from "node:assert/strict";

import { test } from "vitest";

import { nativeColorSchemeFor, resolveTheme } from "./themePreference.ts";

test("system preference follows OS light mode and falls back to dark workbench", () => {
  assert.equal(resolveTheme("light"), "light");
  assert.equal(resolveTheme("dark"), "dark");
  assert.equal(resolveTheme(null), "dark");
  assert.equal(resolveTheme(undefined), "dark");
  assert.equal(resolveTheme("light", "system"), "light");
  assert.equal(resolveTheme("dark", "system"), "dark");
});

test("explicit light or dark preference overrides OS color scheme", () => {
  assert.equal(resolveTheme("light", "dark"), "dark");
  assert.equal(resolveTheme("dark", "light"), "light");
  assert.equal(resolveTheme(null, "light"), "light");
});

test("nativeColorSchemeFor maps system to unspecified and preserves explicit schemes", () => {
  assert.equal(nativeColorSchemeFor("system"), "unspecified");
  assert.equal(nativeColorSchemeFor("dark"), "dark");
  assert.equal(nativeColorSchemeFor("light"), "light");
});
