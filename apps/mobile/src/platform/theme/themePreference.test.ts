import assert from "node:assert/strict";

import { test } from "vitest";

import { resolveTheme } from "./themePreference.ts";

test("OS light 跟随 light，其余回落 dark 工作台", () => {
  assert.equal(resolveTheme("light"), "light");
  assert.equal(resolveTheme("dark"), "dark");
  assert.equal(resolveTheme(null), "dark");
  assert.equal(resolveTheme(undefined), "dark");
});
