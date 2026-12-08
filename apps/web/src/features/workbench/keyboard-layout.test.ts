import { afterEach, expect, test, vi } from "vitest";

import {
  getKeyboardLayout,
  isKeyboardLayoutPending,
  subscribeKeyboardLayout,
} from "./keyboard-layout.ts";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  Reflect.deleteProperty(navigator, "keyboard");
});

function deferredLayoutSource() {
  const source = new EventTarget();
  const reads: ((layout: Map<string, string>) => void)[] = [];
  Object.defineProperty(source, "getLayoutMap", {
    value: () => new Promise<Map<string, string>>((resolve) => reads.push(resolve)),
  });
  Object.defineProperty(navigator, "keyboard", { value: source, configurable: true });
  return { source, reads };
}

test("background layout re-reads keep the confirmed layout and never mark it pending (SIGO-382)", async () => {
  vi.useFakeTimers();
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const { reads } = deferredLayoutSource();
  const stop = subscribeKeyboardLayout(() => {});
  try {
    expect(isKeyboardLayoutPending()).toBe(true);
    vi.advanceTimersByTime(2000);
    expect(reads).toHaveLength(1);
    reads[0]?.(new Map([["KeyA", "a"]]));
    await vi.waitFor(() => expect(isKeyboardLayoutPending()).toBe(false));

    // A periodic check is in flight: the layout has not been invalidated, so preview and import guards must keep accepting it.
    vi.advanceTimersByTime(1000);
    expect(reads).toHaveLength(2);
    expect(isKeyboardLayoutPending()).toBe(false);
    expect(getKeyboardLayout()?.get("KeyA")).toBe("a");

    // The check that finds a different layout publishes it, so environment comparisons see the change.
    vi.advanceTimersByTime(2000);
    expect(reads).toHaveLength(2);
    reads[1]?.(new Map([["KeyA", "q"]]));
    await vi.waitFor(() => expect(getKeyboardLayout()?.get("KeyA")).toBe("q"));
    expect(isKeyboardLayoutPending()).toBe(false);
  } finally {
    stop();
  }
});

test("layoutchange and focus invalidate the layout until the next read settles", async () => {
  const { source, reads } = deferredLayoutSource();
  const stop = subscribeKeyboardLayout(() => {});
  try {
    reads[0]?.(new Map([["KeyA", "a"]]));
    await vi.waitFor(() => expect(isKeyboardLayoutPending()).toBe(false));

    source.dispatchEvent(new Event("layoutchange"));
    expect(isKeyboardLayoutPending()).toBe(true);
    expect(getKeyboardLayout()).toBeUndefined();
    reads[1]?.(new Map([["KeyA", "q"]]));
    await vi.waitFor(() => expect(isKeyboardLayoutPending()).toBe(false));

    window.dispatchEvent(new Event("focus"));
    expect(isKeyboardLayoutPending()).toBe(true);
    reads[2]?.(new Map([["KeyA", "q"]]));
    await vi.waitFor(() => expect(getKeyboardLayout()?.get("KeyA")).toBe("q"));
    expect(isKeyboardLayoutPending()).toBe(false);
  } finally {
    stop();
  }
});
