import assert from "node:assert/strict";

import { test } from "vitest";

import { initialTileTone } from "./tile.ts";

test("initialTileTone 固定输出：两端同名同色的锚点", () => {
  assert.deepEqual(
    ["sigo", "herdbeat", "main", "alpha", "beta", "gamma", "delta", "终端"].map(initialTileTone),
    [3, 2, 2, 3, 1, 4, 1, 4],
  );
});

test("initialTileTone 四档都会出现", () => {
  assert.deepEqual(new Set(["a", "b", "c", "d"].map(initialTileTone)), new Set([1, 2, 3, 4]));
});
