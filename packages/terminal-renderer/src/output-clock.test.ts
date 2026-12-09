// Dual-gear visible output clock (ADR-0047 decision 6): a pure policy driven by an injected clock, so every gear is checked
// against literal timestamps and byte counts from the ADR (200 ms interactive window, 16 ms / 32 ms ticks, 256 KB/s flood).
import { describe, expect, test } from "vitest";

import { OutputClock } from "./output-clock.ts";

describe("OutputClock", () => {
  test("the first output after quiet passes through immediately", () => {
    const clock = new OutputClock();
    expect(clock.output(1, 1_000, 10)).toBe(0);
  });

  test("output within 200 ms of local input passes through immediately even while streaming", () => {
    const clock = new OutputClock();
    clock.output(1, 1_000, 100);
    clock.output(1, 1_010, 200);
    clock.input(1, 1_020);
    expect(clock.output(1, 1_030, 300)).toBe(0);
    expect(clock.output(1, 1_219, 400)).toBe(0);
    // 201 ms after the key: back to the shared streaming tick.
    expect(clock.output(1, 1_221, 500)).toBe(16);
  });

  test("sustained single-stream output coalesces onto the 16 ms tick", () => {
    const clock = new OutputClock();
    expect(clock.output(1, 1_000, 1_000)).toBe(0);
    expect(clock.output(1, 1_016, 2_000)).toBe(16);
    expect(clock.output(1, 1_032, 3_000)).toBe(16);
  });

  test("two panes streaming concurrently step down to the shared 32 ms tick", () => {
    const clock = new OutputClock();
    clock.output(1, 1_000, 1_000);
    clock.output(2, 1_005, 1_000);
    expect(clock.output(1, 1_016, 2_000)).toBe(32);
    expect(clock.output(2, 1_021, 2_000)).toBe(32);
  });

  test("a single stream above 256 KB/s steps down to 32 ms", () => {
    const clock = new OutputClock();
    clock.output(1, 1_000, 0);
    // 100 KiB in 250 ms = 400 KiB/s.
    expect(clock.output(1, 1_100, 40_000)).toBe(16);
    expect(clock.output(1, 1_180, 80_000)).toBe(16);
    expect(clock.output(1, 1_250, 102_400)).toBe(32);
    expect(clock.output(1, 1_266, 104_000)).toBe(32);
  });

  test("a stream below 256 KB/s stays on 16 ms", () => {
    const clock = new OutputClock();
    clock.output(1, 1_000, 0);
    // 50 KiB in 250 ms = 200 KiB/s.
    clock.output(1, 1_100, 20_000);
    clock.output(1, 1_180, 40_000);
    clock.output(1, 1_250, 51_200);
    expect(clock.output(1, 1_266, 52_000)).toBe(16);
  });

  test("a pane that went quiet stops counting as a concurrent stream", () => {
    const clock = new OutputClock();
    clock.output(1, 1_000, 10);
    clock.output(2, 1_000, 10);
    clock.output(1, 1_016, 20);
    // Pane 2 has been silent for longer than the quiet window.
    expect(clock.output(1, 1_400, 30)).toBe(0);
    expect(clock.output(1, 1_416, 40)).toBe(16);
  });

  test("forgetting a pane drops its stream", () => {
    const clock = new OutputClock();
    clock.output(1, 1_000, 10);
    clock.output(2, 1_000, 10);
    clock.forget(2);
    expect(clock.output(1, 1_016, 20)).toBe(16);
  });

  test("a byte counter reset (new screen buffer) does not read as a flood", () => {
    const clock = new OutputClock();
    clock.output(1, 1_000, 4_000_000);
    clock.output(1, 1_250, 10);
    expect(clock.output(1, 1_266, 20)).toBe(16);
  });
});
