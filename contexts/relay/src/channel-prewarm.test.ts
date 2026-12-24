import { expect, test, vi } from "vitest";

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

test("standing demands all open, a few at a time, without taking the four extra seats", () => {
  vi.useFakeTimers();
  try {
    const open = new Set<string>();
    const planner = new ChannelPrewarm((environment) => {
      open.add(environment);
      return () => open.delete(environment);
    });
    for (let index = 0; index < 10; index += 1)
      planner.set(`inbox-${index}`, `computer-${index}`, "standing");
    // The first demand opens at once; what comes with it waits for the next batch.
    expect(open).toEqual(new Set(["computer-0"]));
    vi.advanceTimersByTime(500);
    expect(open.size).toBe(5);
    for (const recent of ["a", "b", "c", "d", "e"]) planner.set(recent, recent, "recent");
    vi.advanceTimersByTime(1_000);
    expect([...open].filter((name) => name.startsWith("computer-"))).toHaveLength(10);
    expect([...open].filter((name) => !name.startsWith("computer-")).sort()).toEqual([
      "b",
      "c",
      "d",
      "e",
    ]);
  } finally {
    vi.useRealTimers();
  }
});

test("a computer that leaves the front keeps its standing seat without waiting", () => {
  vi.useFakeTimers();
  try {
    const open = new Set<string>();
    const planner = new ChannelPrewarm((environment) => {
      open.add(environment);
      return () => open.delete(environment);
    });
    planner.set("other", "other", "standing");
    planner.set("page", "front", "current");
    expect(open).toEqual(new Set(["other"]));
    planner.set("page", "front", "standing");
    expect(open).toEqual(new Set(["other", "front"]));
    planner.delete("page");
    expect(open).toEqual(new Set(["other"]));
  } finally {
    vi.useRealTimers();
  }
});
