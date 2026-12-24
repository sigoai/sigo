// @vitest-environment node
import { afterEach, expect, test, vi } from "vitest";

import { createLatencyTracer } from "../dev-hud/latency-trace.ts";
import { KeyTrace } from "./key-trace.ts";

afterEach(() => vi.restoreAllMocks());

function setup(enabled = true) {
  const now = vi.spyOn(performance, "now");
  const input = new EventTarget();
  const tracer = createLatencyTracer({ enabled });
  const trace = new KeyTrace(input, new AbortController().signal, tracer);
  return {
    tracer,
    press(at: number) {
      const event = new Event("keydown");
      Object.defineProperty(event, "timeStamp", { value: at });
      input.dispatchEvent(event);
    },
    type: (kind: "text" | "paste" = "text") =>
      trace.command({ kind: "type", input: { kind, text: "a" } }),
    /** A screen whose new output reached the channel at `arrived`, after a send at `sent`. */
    screen(sent: number, arrived: number) {
      const { timeOrigin } = performance;
      trace.screen({ times: { sentAt: timeOrigin + sent, arrivedAt: timeOrigin + arrived } });
    },
    screenWithoutOutput: () => trace.screen({ times: undefined }),
    drawn(at: number) {
      now.mockReturnValue(at);
      trace.command({ kind: "drawn" });
    },
  };
}

test("a key is split into the way to the channel, the round trip and the way to the frame", () => {
  const { tracer, press, type, screen, drawn } = setup();
  press(100);
  type();
  screen(103, 110);
  drawn(115);
  const [sample] = tracer.samples();
  expect(sample?.hops["input"]).toBeCloseTo(3, 1);
  expect(sample?.hops["round-trip"]).toBeCloseTo(7, 1);
  expect(sample?.hops["paint"]).toBeCloseTo(5, 1);
  expect(sample?.total).toBe(15);
});

test("a screen that cannot hold the echo does not end the trace", () => {
  const { tracer, press, type, screen, screenWithoutOutput, drawn } = setup();
  press(100);
  type();
  screenWithoutOutput();
  drawn(101);
  // Output that came before the key was sent.
  screen(90, 102);
  drawn(104);
  expect(tracer.samples()).toEqual([]);
  screen(103, 110);
  drawn(115);
  expect(tracer.samples()).toHaveLength(1);
});

test("a key that types nothing, a paste, and a HUD that is off leave no trace", () => {
  const on = setup();
  on.press(100);
  on.screen(103, 110);
  on.drawn(115);
  on.type("paste");
  on.screen(203, 210);
  on.drawn(215);
  expect(on.tracer.samples()).toEqual([]);

  const off = setup(false);
  off.press(100);
  off.type();
  off.screen(103, 110);
  off.drawn(115);
  expect(off.tracer.samples()).toEqual([]);
});
