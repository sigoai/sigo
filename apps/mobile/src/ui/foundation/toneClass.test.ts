import assert from "node:assert/strict";

import { test } from "vitest";

import { toneClass } from "./toneClass.ts";

test("tone 映射到通用状态色", () => {
  assert.equal(toneClass("success"), "text-status-done");
  assert.equal(toneClass("warning"), "text-status-attention");
  assert.equal(toneClass("accent"), "text-accent");
  assert.equal(toneClass("destructive"), "text-danger");
  assert.equal(toneClass("neutral"), "text-fg-subtle");
});

test("不传 tone 用主文字色", () => {
  assert.equal(toneClass(undefined), "text-fg");
});
