import { describe, expect, it } from "vitest";

import { itemRefKey } from "./item-ref.ts";

describe("itemRefKey", () => {
  it("identifies an item by kind and ids, whatever the property order", () => {
    expect(itemRefKey({ kind: "space", environmentId: "e1", coreId: "c1", spaceId: "s1" })).toBe(
      itemRefKey({ spaceId: "s1", coreId: "c1", environmentId: "e1", kind: "space" }),
    );
    expect(itemRefKey({ kind: "task", workspaceId: "w1", taskId: "t1" })).toBe(
      '["task","w1","t1"]',
    );
  });

  it("keeps different kinds and different ids apart", () => {
    const keys = new Set([
      itemRefKey({ kind: "bot", environmentId: "e1", botId: "b1" }),
      itemRefKey({ kind: "computer", environmentId: "e1" }),
      itemRefKey({ kind: "bot", environmentId: "e1", botId: "b2" }),
      itemRefKey({ kind: "bot", environmentId: "e1:b", botId: "1" }),
      itemRefKey({ kind: "bot", environmentId: "e1", botId: "b:1" }),
    ]);
    expect(keys.size).toBe(5);
  });
});
