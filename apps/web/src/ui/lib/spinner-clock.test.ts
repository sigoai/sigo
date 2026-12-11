import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { createSpinnerClock, SPINNER_FRAME_MS } from "./spinner-clock.ts";

function setHidden(hidden: boolean) {
  Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
  document.dispatchEvent(new Event("visibilitychange"));
}

describe("createSpinnerClock", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    setHidden(false);
  });
  afterEach(() => {
    vi.useRealTimers();
    setHidden(false);
  });

  test("advances every subscribed spinner on one shared tick", () => {
    const clock = createSpinnerClock();
    const first = document.createElement("span");
    const second = document.createElement("span");
    const stopFirst = clock.subscribe(first);
    expect(first.dataset.frame).toBe("0");

    vi.advanceTimersByTime(SPINNER_FRAME_MS);
    const stopSecond = clock.subscribe(second);
    // A late subscriber joins on the current frame instead of starting its own phase.
    expect(second.dataset.frame).toBe("1");

    vi.advanceTimersByTime(SPINNER_FRAME_MS);
    expect([first.dataset.frame, second.dataset.frame]).toEqual(["2", "2"]);
    expect(vi.getTimerCount()).toBe(1);
    stopFirst();
    stopSecond();
  });

  test("wraps after ten frames", () => {
    const clock = createSpinnerClock();
    const element = document.createElement("span");
    const stop = clock.subscribe(element);
    vi.advanceTimersByTime(SPINNER_FRAME_MS * 10);
    expect(element.dataset.frame).toBe("0");
    stop();
  });

  test("stops ticking when the last spinner leaves", () => {
    const clock = createSpinnerClock();
    const stop = clock.subscribe(document.createElement("span"));
    expect(vi.getTimerCount()).toBe(1);
    stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  test("stops while the page is hidden and resumes when it is visible again", () => {
    const clock = createSpinnerClock();
    const element = document.createElement("span");
    const stop = clock.subscribe(element);

    setHidden(true);
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(SPINNER_FRAME_MS * 3);
    expect(element.dataset.frame).toBe("0");

    setHidden(false);
    vi.advanceTimersByTime(SPINNER_FRAME_MS);
    expect(element.dataset.frame).toBe("1");
    stop();
  });

  test("keeps ticking while the window is unfocused", () => {
    const clock = createSpinnerClock();
    const element = document.createElement("span");
    const stop = clock.subscribe(element);
    window.dispatchEvent(new Event("blur"));
    vi.advanceTimersByTime(SPINNER_FRAME_MS);
    expect(element.dataset.frame).toBe("1");
    stop();
  });
});
