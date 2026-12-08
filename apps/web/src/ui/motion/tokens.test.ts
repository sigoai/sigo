import { MOTION_DURATION, MOTION_EASING, MOTION_SPRING } from "@sigo/design-tokens";
import { describe, expect, it } from "vitest";

import { motionDuration, motionEasing, motionSpring } from "./tokens.ts";

describe("motion tokens", () => {
  it("时长从 design-tokens 的毫秒换算成 motion 需要的秒", () => {
    for (const key of Object.keys(MOTION_DURATION) as (keyof typeof MOTION_DURATION)[]) {
      expect(motionDuration[key]).toBe(MOTION_DURATION[key].value / 1000);
    }
  });

  it("缓动与弹簧直接复用同一份设计 token", () => {
    expect(motionEasing).toEqual(MOTION_EASING);
    expect(motionSpring).toEqual(MOTION_SPRING);
  });
});
