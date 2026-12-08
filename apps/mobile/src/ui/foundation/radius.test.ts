import assert from "node:assert/strict";

import { test } from "vitest";

import { RAD, capsule, capsuleShape, concentric } from "./radius.ts";

test("fixed 圆角档来自 design-tokens RADIUS", () => {
  assert.equal(RAD.xs, 4);
  assert.equal(RAD.card, 14);
  assert.equal(RAD.sheet, 20);
  assert.equal(RAD.full, 999);
});

test("胶囊圆角恒为高的一半", () => {
  assert.equal(capsule(34.33), 17.165);
  assert.equal(capsule(50.33), 25.165);
  assert.deepEqual(capsuleShape(28), { height: 28, borderRadius: 14 });
});

test("同心圆角内 = 外 − 内边距，下限 0", () => {
  assert.equal(concentric(14, 6), 8);
  assert.equal(concentric(6, 10), 0);
});
