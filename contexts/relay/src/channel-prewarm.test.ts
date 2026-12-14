import { expect, test } from "vitest";

import { ChannelPrewarm } from "./channel-prewarm.ts";

test("all owners share four extra seats and promotion preserves the routed Computer", () => {
  const open = new Set<string>();
  const planner = new ChannelPrewarm((environment) => {
    expect(open.size).toBeLessThan(4);
    open.add(environment);
    return () => open.delete(environment);
  });
  planner.set("route", "current", "current");
  planner.set("recent-a", "a", "recent");
  planner.set("recent-b", "b", "recent");
  planner.set("recent-current", "current", "recent");
  planner.set("window-pointer", "c", "pointer");
  planner.set("window-focus", "d", "focus");
  planner.set("push", "e", "notification");
  planner.set("other-window", "e", "focus");
  expect(open).toEqual(new Set(["b", "c", "d", "e"]));
  planner.set("other-route", "e", "current");
  expect(open).toEqual(new Set(["a", "b", "c", "d"]));
  planner.delete("window-pointer");
  expect(open).toEqual(new Set(["a", "b", "d"]));
});
