import assert from "node:assert/strict";

import { test } from "vitest";

import { skeletonSlotKeys } from "./skeletonSlotKeys.ts";

test("槽位 key 稳定且不随渲染变化", () => {
  assert.deepEqual(skeletonSlotKeys("inbox", 3), ["inbox-slot-0", "inbox-slot-1", "inbox-slot-2"]);
  assert.deepEqual(skeletonSlotKeys("inbox", 0), []);
});
