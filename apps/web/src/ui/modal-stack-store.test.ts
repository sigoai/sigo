import { describe, expect, test, vi } from "vitest";

import { createModalStackStore } from "./modal-stack-store.ts";

describe("modal stack store", () => {
  test("按登记顺序发布快照，栈顶是最后登记项", () => {
    const schedule: Array<() => void> = [];
    const store = createModalStackStore((publish) => schedule.push(publish));
    const listener = vi.fn();
    const unsubscribe = store.subscribe(listener);

    const unregisterFirst = store.register("body|first");
    const unregisterSecond = store.register("body|second");

    expect(store.getSnapshot()).toEqual(["body|first", "body|second"]);
    expect(store.getServerSnapshot()).toBe(store.getSnapshot());
    expect(listener).toHaveBeenCalledTimes(2);

    unregisterSecond();
    // Unregistering is deferred to the next frame so subscribers still see the previous stack during close animations.
    expect(store.getSnapshot()).toEqual(["body|first", "body|second"]);
    expect(schedule).toHaveLength(1);

    schedule.shift()?.();
    expect(store.getSnapshot()).toEqual(["body|first"]);

    unregisterFirst();
    schedule.shift()?.();
    expect(store.getSnapshot()).toEqual([]);

    unsubscribe();
    expect(listener).toHaveBeenCalledTimes(4);
  });

  test("重复注销不产生额外快照", () => {
    const schedule: Array<() => void> = [];
    const store = createModalStackStore((publish) => schedule.push(publish));
    const unregister = store.register("body|only");

    unregister();
    unregister();
    schedule.shift()?.();

    expect(store.getSnapshot()).toEqual([]);
    expect(schedule).toHaveLength(0);
  });
});
