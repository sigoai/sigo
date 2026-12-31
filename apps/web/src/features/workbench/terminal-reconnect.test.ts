import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { Reconnect, type WaitCause } from "./terminal-reconnect.ts";

const live: Reconnect[] = [];

beforeEach(() => {
  vi.useFakeTimers();
  // The longest wait that the jitter allows.
  vi.spyOn(Math, "random").mockReturnValue(1);
});
afterEach(() => {
  for (const reconnect of live.splice(0)) reconnect.dispose();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Every try fails at once. `tries` holds the time of each, in milliseconds after the first loss. */
function failing() {
  const reported: WaitCause[] = [];
  const reconnect = new Reconnect((cause) => reported.push(cause));
  live.push(reconnect);
  const start = performance.now();
  const tries: number[] = [];
  const attempt = () => {
    tries.push(Math.round(performance.now() - start));
    reconnect.after(attempt);
  };
  reconnect.after(attempt);
  return { reconnect, reported, tries };
}

test("the wait grows to a second while the computer keeps control, and then to 30 seconds", () => {
  const { tries } = failing();
  vi.advanceTimersByTime(150_000);
  const waits = tries.map((at, index) => at - (tries[index - 1] ?? 0));
  expect(waits).toEqual([
    100, 200, 400, 800, 1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000, 2000, 4000,
    8000, 16_000, 30_000, 30_000, 30_000,
  ]);
});

test("panes that lost the computer together do not come back at the same moment", () => {
  vi.mocked(Math.random).mockReturnValueOnce(0);
  const early = failing();
  const late = failing();
  vi.advanceTimersByTime(100);
  expect(early.tries[0]).toBe(50);
  expect(late.tries[0]).toBe(100);
});

test("a network that returns ends the wait, and the next waits are short again", () => {
  const { tries } = failing();
  vi.advanceTimersByTime(60_000);
  const before = tries.length;
  globalThis.dispatchEvent(new Event("online"));
  expect(tries).toHaveLength(before + 1);
  vi.advanceTimersByTime(300);
  expect(tries).toHaveLength(before + 3);
});

test("a channel that another pane brought back ends the wait", () => {
  const { reconnect, tries } = failing();
  vi.advanceTimersByTime(20_000);
  const before = tries.length;
  reconnect.channel({ status: "live" });
  expect(tries).toHaveLength(before + 1);
});

test("a loss shorter than three seconds is not reported", () => {
  const { reconnect, reported } = failing();
  vi.advanceTimersByTime(2_900);
  reconnect.live();
  vi.advanceTimersByTime(10_000);
  expect(reported).toEqual([]);
});

test("a longer loss is reported once, and again when its cause becomes known", () => {
  const { reconnect, reported } = failing();
  vi.advanceTimersByTime(3_100);
  expect(reported).toEqual(["unknown"]);
  reconnect.channel({ status: "offline", failure: "unreachable" });
  reconnect.channel({ status: "connecting" });
  reconnect.channel({ status: "offline", failure: "unreachable" });
  expect(reported).toEqual(["unknown", "offline"]);
});

test("a page that is shown again says it when its first try hangs", () => {
  const reported: WaitCause[] = [];
  const reconnect = new Reconnect((cause) => reported.push(cause));
  live.push(reconnect);
  const hang = vi.fn<() => void>();
  const page = { hidden: true };
  vi.stubGlobal("document", page);
  reconnect.hold(hang);
  globalThis.dispatchEvent(new Event("online"));
  reconnect.channel({ status: "live" });
  vi.advanceTimersByTime(300_000);
  expect(hang).not.toHaveBeenCalled();
  expect(reported).toEqual([]);
  page.hidden = false;
  reconnect.now();
  expect(hang).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(3_100);
  expect(reported).toEqual(["unknown"]);
});

test("a browser without a network does not say that the computer is offline", () => {
  vi.stubGlobal("navigator", { onLine: false });
  const { reconnect, reported } = failing();
  reconnect.channel({ status: "offline", failure: "unreachable" });
  vi.advanceTimersByTime(3_100);
  expect(reported).toEqual(["unknown"]);
});

test("streams that open and end at once are not retried faster than once a second", () => {
  const { reconnect, tries } = failing();
  vi.advanceTimersByTime(20_000);
  reconnect.live();
  const before = tries.length;
  reconnect.after(() => tries.push(0));
  vi.advanceTimersByTime(900);
  expect(tries).toHaveLength(before);
  vi.advanceTimersByTime(200);
  expect(tries).toHaveLength(before + 1);
});
