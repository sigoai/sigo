import { afterEach, describe, expect, test, vi } from "vitest";

import { ScrollPosition } from "./view-scroll.ts";

// Line / page wheel easing (SIGO-192): time advances via caller-supplied frame timestamps fed directly here instead of waiting for real display frames,
// so behavior under heavy load or slow frames remains deterministic. The view layer (smooth-scroll.test.ts) checks only the final state.

afterEach(() => {
  vi.restoreAllMocks();
});

function position(scrollback = 25) {
  let renders = 0;
  const scroll = new ScrollPosition({
    scrollbackLength: () => scrollback,
    offsetChanged() {},
    fractionChanged() {},
    requestRender() {
      renders += 1;
    },
  });
  return { scroll, renders: () => renders };
}

const at = (scroll: ScrollPosition) => scroll.offset + scroll.fraction;

describe("滚动缓动", () => {
  test("按 60Hz 推进：途中停在两行之间、单调前进，有限帧内落到整行并停下", () => {
    vi.spyOn(performance, "now").mockReturnValue(1000);
    const { scroll, renders } = position();
    scroll.scrollBy(3, true);
    scroll.step(1016);
    expect(at(scroll)).toBeGreaterThan(0);
    expect(at(scroll)).toBeLessThan(3);

    const seen = [at(scroll)];
    let now = 1016;
    for (let frame = 0; frame < 60 && at(scroll) !== 3; frame += 1) {
      now += 16;
      scroll.step(now);
      seen.push(at(scroll));
    }
    expect(seen.every((value, index) => index === 0 || value >= (seen[index - 1] ?? 0))).toBe(true);
    expect(scroll.offset).toBe(3);
    expect(scroll.fraction).toBe(0);
    // Stop requesting frames once the target is reached.
    const before = renders();
    scroll.step(now + 16);
    expect(renders()).toBe(before);
  });

  test("一帧卡很久（负载高）也不越过目标", () => {
    vi.spyOn(performance, "now").mockReturnValue(1000);
    const { scroll } = position();
    scroll.scrollBy(3, true);
    scroll.step(1500);
    expect(at(scroll)).toBeLessThanOrEqual(3);
    scroll.step(1516);
    expect(scroll.offset).toBe(3);
    expect(scroll.fraction).toBe(0);
  });
});
