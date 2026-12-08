import { describe, expect, it } from "vitest";

import { defaultTransition, presence, transitions } from "./presets.ts";

// Expected values come from ADR-0010 and design-tokens millisecond scales (150/200/250/400ms), without recomputing the implementation.
describe("motion presets", () => {
  it("进场 200ms 软停，离场 150ms 慢起快走", () => {
    expect(transitions.enter).toEqual({ duration: 0.2, ease: [0, 0, 0.58, 1] });
    expect(transitions.exit).toEqual({ duration: 0.15, ease: [0.42, 0, 1, 1] });
    expect(transitions.exit.duration).toBeLessThan(transitions.enter.duration);
  });

  it("默认过渡是 standard，整块面板不超过 400ms 上限", () => {
    expect(defaultTransition).toEqual({ duration: 0.2, ease: [0.4, 0, 0.2, 1] });
    const timed = Object.values(transitions).flatMap((transition) =>
      "duration" in transition ? [transition.duration] : [],
    );
    expect(timed).toHaveLength(7);
    expect(Math.max(...timed)).toBe(0.4);
  });

  it("provides fast (150ms) and slow (300ms) standard-easing presets", () => {
    expect(transitions.fast).toEqual({ duration: 0.15, ease: [0.4, 0, 0.2, 1] });
    expect(transitions.slow).toEqual({ duration: 0.3, ease: [0.4, 0, 0.2, 1] });
  });

  it("可打断的位移用临界附近的弹簧，不用时长", () => {
    expect(transitions.spring).toEqual({ type: "spring", stiffness: 400, damping: 35, mass: 1 });
  });

  it("每个进出场预设都用 enter 进、exit 出，并回到初始态", () => {
    for (const preset of Object.values(presence)) {
      expect(preset.animate.transition).toBe(transitions.enter);
      expect(preset.exit.transition).toBe(transitions.exit);
      const { transition: _ignored, ...exitTarget } = preset.exit;
      expect(exitTarget).toEqual(preset.initial);
    }
  });
});
