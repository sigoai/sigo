import { describe, expect, it } from "vitest";

import {
  advanceQuickSwitch,
  QUICK_SWITCH_IDLE,
  stepQuickSwitch,
  type QuickSwitchEvent,
  type QuickSwitchPhase,
} from "./quick-switch.ts";

const press = (repeat = false, composing = false): QuickSwitchEvent => ({
  kind: "press",
  repeat,
  composing,
});
const release = (selectionAvailable = true): QuickSwitchEvent => ({
  kind: "release",
  selectionAvailable,
});

/** Runs events from a phase and returns the final phase plus every effect in order. */
function run(events: readonly QuickSwitchEvent[], from: QuickSwitchPhase = QUICK_SWITCH_IDLE) {
  let phase = from;
  const effects: string[] = [];
  for (const event of events) {
    const step = stepQuickSwitch(phase, event);
    phase = step.phase;
    if (step.effect) effects.push(step.effect);
  }
  return { phase, effects };
}

describe("stepQuickSwitch", () => {
  it("a single press opens Spaces, and releasing Cmd leaves it open for typing without committing", () => {
    expect(run([press()])).toEqual({ phase: "held", effects: ["open-spaces"] });
    expect(run([press(), release()])).toEqual({ phase: "open", effects: ["open-spaces"] });
  });

  it("a second distinct press while Cmd is held starts quick switch and advances; release commits", () => {
    expect(run([press(), press()])).toEqual({
      phase: "switching",
      effects: ["open-spaces", "advance"],
    });
    expect(run([press(), press(), press(), release()])).toEqual({
      phase: "idle",
      effects: ["open-spaces", "advance", "advance", "commit"],
    });
  });

  it("a later Cmd+P on the open Spaces Scope starts quick switch again", () => {
    expect(run([press(), release(), press(), release()])).toEqual({
      phase: "idle",
      effects: ["open-spaces", "advance", "commit"],
    });
  });

  it("key repeat never opens, advances, or arms quick switch", () => {
    expect(run([press(true)])).toEqual({ phase: "idle", effects: [] });
    expect(run([press(), press(true), press(true), release()])).toEqual({
      phase: "open",
      effects: ["open-spaces"],
    });
    expect(run([press(), press(), press(true)])).toEqual({
      phase: "switching",
      effects: ["open-spaces", "advance"],
    });
  });

  it("focus loss cancels quick switch without committing and leaves the palette open", () => {
    expect(run([press(), press(), { kind: "blur" }, release()])).toEqual({
      phase: "open",
      effects: ["open-spaces", "advance"],
    });
  });

  it("Esc during quick switch cancels and closes the palette without committing", () => {
    expect(run([press(), press(), { kind: "escape" }, release()])).toEqual({
      phase: "idle",
      effects: ["open-spaces", "advance", "dismiss"],
    });
  });

  it("Esc before quick switch is armed is left to the palette key grammar", () => {
    expect(stepQuickSwitch("held", { kind: "escape" })).toEqual({ phase: "open" });
    expect(stepQuickSwitch("open", { kind: "escape" })).toEqual({ phase: "open" });
  });

  it("IME composition never opens, advances, or commits", () => {
    expect(run([press(false, true)])).toEqual({ phase: "idle", effects: [] });
    expect(run([press(), press(), { kind: "composition" }, release()])).toEqual({
      phase: "open",
      effects: ["open-spaces", "advance"],
    });
    expect(run([press(), press(false, true), release()])).toEqual({
      phase: "open",
      effects: ["open-spaces"],
    });
  });

  it("does not commit a selection that became unavailable before Cmd was released", () => {
    expect(run([press(), press(), release(false)])).toEqual({
      phase: "open",
      effects: ["open-spaces", "advance"],
    });
  });

  it("closing the palette or leaving the Spaces Scope resets to idle", () => {
    expect(stepQuickSwitch("switching", { kind: "reset" })).toEqual({ phase: "idle" });
    expect(run([press(), press(), { kind: "reset" }, release()])).toEqual({
      phase: "idle",
      effects: ["open-spaces", "advance"],
    });
  });
});

describe("advanceQuickSwitch", () => {
  const rows = [
    { id: "a", available: true },
    { id: "b", available: false },
    { id: "c", available: true },
    { id: "current", available: true },
  ];

  it("moves to the next available row in recent order and wraps", () => {
    expect(advanceQuickSwitch(rows, "a")).toBe("c");
    expect(advanceQuickSwitch(rows, "c")).toBe("current");
    expect(advanceQuickSwitch(rows, "current")).toBe("a");
  });

  it("applies presses that arrived before the rows did, so fast presses are never lost", () => {
    expect(advanceQuickSwitch(rows, "a", 2)).toBe("current");
    expect(advanceQuickSwitch(rows, "a", 0)).toBe("a");
  });

  it("starts at the first available row when nothing is selected", () => {
    expect(advanceQuickSwitch(rows, "")).toBe("a");
    expect(advanceQuickSwitch([], "")).toBeUndefined();
    expect(advanceQuickSwitch([{ id: "x", available: false }], "")).toBeUndefined();
  });
});
