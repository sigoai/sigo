import assert from "node:assert/strict";

import { test } from "vitest";

import { MIN_HIT_TARGET, hitSlopFor, verticalHitSlop } from "./hitTarget.ts";

test("最小命中区来自 design-tokens 的 iOS 实测值 44", () => {
  assert.equal(MIN_HIT_TARGET, 44);
});

test("小控件按差值向上取整补足两侧", () => {
  assert.equal(hitSlopFor(44), 0);
  assert.equal(hitSlopFor(40), 2);
  assert.equal(hitSlopFor(41), 2);
  assert.equal(hitSlopFor(0), 22);
});

test("高度不足的胶囊只补上下", () => {
  assert.deepEqual(verticalHitSlop(34.33), { top: 5, bottom: 5 });
});
