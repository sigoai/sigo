import assert from "node:assert/strict";

import { test } from "vitest";

import { spaceTileTone } from "./tile.ts";

test("spaceTileTone 固定输出：两端同名同色的锚点", () => {
  assert.deepEqual(
    ["sigo", "herdbeat", "main", "alpha", "beta", "gamma", "delta", "终端"].map(spaceTileTone),
    [3, 2, 2, 3, 1, 4, 1, 4],
  );
});

test("spaceTileTone 四档都会出现", () => {
  assert.deepEqual(new Set(["a", "b", "c", "d"].map(spaceTileTone)), new Set([1, 2, 3, 4]));
});
