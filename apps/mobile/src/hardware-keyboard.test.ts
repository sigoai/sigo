import { describe, expect, it, vi } from "vitest";

import type { HardwareKeyboardModule } from "../modules/hardware-keyboard/index.ts";
import { createHardwareKeyboardSignal, onHardwareDigit } from "./hardware-keyboard.ts";

function fakeNative(connected: boolean) {
  let listener: ((event: unknown) => void) | undefined;
  const remove = vi.fn(() => {
    listener = undefined;
  });
  const native: HardwareKeyboardModule = {
    isConnected: () => connected,
    addListener: (_name, next) => {
      listener = next;
      return { remove };
    },
  };
  return { native, emit: (event: unknown) => listener?.(event), remove };
}

describe("hardware keyboard signal", () => {
  it("reports no keyboard where the native module is missing", () => {
    const signal = createHardwareKeyboardSignal(null);

    expect(signal.getState()).toBe(false);
    expect(() => signal.subscribe(() => undefined)()).not.toThrow();
  });

  it("starts from the native state and follows connect and disconnect events", () => {
    const { native, emit, remove } = fakeNative(true);
    const signal = createHardwareKeyboardSignal(native);
    const changed = vi.fn();

    expect(signal.getState()).toBe(true);
    const unsubscribe = signal.subscribe(changed);
    emit({ connected: false });

    expect(signal.getState()).toBe(false);
    expect(changed).toHaveBeenCalledTimes(1);

    unsubscribe();
    expect(remove).toHaveBeenCalledTimes(1);
  });

  it("ignores malformed native events", () => {
    const { native, emit } = fakeNative(false);
    const signal = createHardwareKeyboardSignal(native);
    const changed = vi.fn();
    signal.subscribe(changed);

    emit({ connected: "yes" });
    emit(undefined);

    expect(signal.getState()).toBe(false);
    expect(changed).not.toHaveBeenCalled();
  });
});

describe("number keys", () => {
  it("passes the digits on until it is stopped, and nothing else", () => {
    const { native, emit, remove } = fakeNative(true);
    const onDigit = vi.fn();
    const stop = onHardwareDigit(onDigit, native);

    emit({ digit: 2 });
    emit({ digit: 0 });
    emit(undefined);

    expect(onDigit.mock.calls).toEqual([[2]]);
    stop();
    expect(remove).toHaveBeenCalledTimes(1);
  });
});
