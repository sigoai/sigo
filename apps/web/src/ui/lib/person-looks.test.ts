import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { usePersonLooks } from "./person-looks.ts";

const hidden = vi.spyOn(document, "hidden", "get");

beforeEach(() => {
  vi.useFakeTimers();
  hidden.mockReturnValue(false);
});
afterEach(() => vi.useRealTimers());

function show(shown: boolean) {
  hidden.mockReturnValue(!shown);
  act(() => void document.dispatchEvent(new Event("visibilitychange")));
}
const pass = (seconds: number) => act(() => void vi.advanceTimersByTime(seconds * 1000));
const move = () => act(() => void window.dispatchEvent(new Event("pointermove")));

test("nobody looks at a page that is not on the screen", () => {
  const { result } = renderHook(() => usePersonLooks());
  expect(result.current).toBe(true);
  show(false);
  expect(result.current).toBe(false);
  move();
  expect(result.current).toBe(false);
  show(true);
  expect(result.current).toBe(true);
});

test("who left the page open looks at it again with the next touch", () => {
  const { result } = renderHook(() => usePersonLooks());
  pass(100);
  move();
  pass(100);
  expect(result.current).toBe(true);
  pass(21);
  expect(result.current).toBe(false);
  move();
  expect(result.current).toBe(true);
});
