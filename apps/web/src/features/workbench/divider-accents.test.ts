import { afterEach, describe, expect, test, vi } from "vitest";

import { DividerAccents } from "./divider-accents.ts";

function divider() {
  const element = document.createElement("div");
  element.className = "layout-divider";
  element.tabIndex = 0;
  document.body.append(element);
  return element;
}

describe("DividerAccents (SIGO-352, SIGO-529)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.innerHTML = "";
  });

  test("fades the accent line in on hover and out on leave over the instant duration (100ms)", () => {
    let now = 1_000;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const onChange = vi.fn();
    const accents = new DividerAccents(onChange);
    const element = divider();
    accents.attach(element);
    expect(accents.opacity(element)).toBe(0);

    element.dispatchEvent(new PointerEvent("pointerenter"));
    expect(onChange).toHaveBeenCalledTimes(1);
    now += 50;
    expect(accents.opacity(element)).toBeCloseTo(0.5);
    expect(accents.fading()).toBe(true);
    now += 50;
    expect(accents.opacity(element)).toBe(1);
    expect(accents.fading()).toBe(false);

    element.dispatchEvent(new PointerEvent("pointerleave"));
    now += 25;
    expect(accents.opacity(element)).toBeCloseTo(0.75);
    now += 75;
    expect(accents.opacity(element)).toBe(0);
    accents.dispose();
  });

  test("stays lit while dragging, until the pointer leaves after release", () => {
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const accents = new DividerAccents(vi.fn());
    const element = divider();
    accents.attach(element);
    element.dispatchEvent(new PointerEvent("pointerdown", { button: 0 }));
    element.dispatchEvent(new PointerEvent("pointerleave"));
    now += 200;
    expect(accents.opacity(element)).toBe(1);
    // Released over the divider as far as the captured events tell: the line stays.
    document.dispatchEvent(new PointerEvent("pointerup"));
    now += 200;
    expect(accents.opacity(element)).toBe(1);
    // The browser reports the pointer off the divider once the capture is released.
    element.dispatchEvent(new PointerEvent("pointerleave"));
    now += 200;
    expect(accents.opacity(element)).toBe(0);
    accents.dispose();
  });

  test("fades out while resizing is disabled and back in when it is re-enabled under the pointer", async () => {
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const onChange = vi.fn();
    const accents = new DividerAccents(onChange);
    const element = divider();
    accents.attach(element);
    element.dispatchEvent(new PointerEvent("pointerenter"));
    now += 200;
    expect(accents.opacity(element)).toBe(1);

    element.setAttribute("aria-disabled", "true");
    await Promise.resolve();
    expect(onChange).toHaveBeenCalledTimes(2);
    now += 200;
    expect(accents.opacity(element)).toBe(0);

    element.removeAttribute("aria-disabled");
    await Promise.resolve();
    expect(onChange).toHaveBeenCalledTimes(3);
    now += 200;
    expect(accents.opacity(element)).toBe(1);

    accents.detach(element);
    expect(accents.opacity(element)).toBe(0);
  });
});
