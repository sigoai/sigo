import { describe, expect, it } from "vitest";

import { createLongFrames } from "./long-frames.ts";

// Entry shape follows the Long Animation Frames API (`PerformanceLongAnimationFrameTiming.toJSON()`).
describe("主线程长帧", () => {
  it("按脚本归因汇总：同一来源合并次数与耗时，按耗时从高到低", () => {
    const frames = createLongFrames({ supported: true });
    frames.record({
      startTime: 10,
      duration: 120,
      blockingDuration: 70,
      scripts: [
        {
          invoker: "FrameRequestCallback",
          sourceURL: "http://127.0.0.1/assets/terminal-view-abc.js",
          sourceFunctionName: "render",
          duration: 90,
        },
        { invoker: "DOMWindow.onmessage", sourceURL: "", sourceFunctionName: "", duration: 20 },
      ],
    });
    frames.record({
      startTime: 400,
      duration: 60,
      blockingDuration: 10,
      scripts: [
        {
          invoker: "FrameRequestCallback",
          sourceURL: "http://127.0.0.1/assets/terminal-view-abc.js",
          sourceFunctionName: "render",
          duration: 40,
        },
      ],
    });
    const summary = frames.summary();
    expect(summary).toMatchObject({ supported: true, count: 2, totalMs: 180, blockingMs: 80 });
    expect(summary.top).toEqual([
      {
        source: "FrameRequestCallback render@terminal-view-abc.js",
        count: 2,
        durationMs: 130,
      },
      { source: "DOMWindow.onmessage", count: 1, durationMs: 20 },
    ]);
  });

  it("ignores unknown entries and records scriptless long frames as unattributed", () => {
    const frames = createLongFrames({ supported: true });
    frames.record({ startTime: "x" });
    frames.record({ startTime: 0, duration: 80 });
    expect(frames.summary()).toMatchObject({
      count: 1,
      top: [{ source: "(unattributed)", count: 1, durationMs: 80 }],
    });
    frames.reset();
    expect(frames.summary().count).toBe(0);
  });
});
