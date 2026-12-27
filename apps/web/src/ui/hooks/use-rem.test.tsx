import { act, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import { useRem, useRemeasureOnRem } from "./use-rem.ts";

let resized: (() => void) | undefined;
const disconnect = vi.fn();

class FakeResizeObserver implements ResizeObserver {
  constructor(callback: ResizeObserverCallback) {
    resized = () => callback([], this);
  }
  observe() {}
  unobserve() {}
  disconnect = disconnect;
}

const measure = vi.fn();
const virtualizer = { measure };

function Rows() {
  const rem = useRem();
  useRemeasureOnRem(virtualizer, rem);
  return <output>{2.25 * rem}</output>;
}

afterEach(() => {
  document.documentElement.style.fontSize = "";
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

test("follows the browser's font size and measures rows again only when it changed", () => {
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
  document.documentElement.style.fontSize = "16px";
  const view = render(<Rows />);
  expect(screen.getByRole("status")).toHaveTextContent("36");
  act(() => resized?.());
  expect(measure).not.toHaveBeenCalled();

  document.documentElement.style.fontSize = "20px";
  act(() => resized?.());
  expect(screen.getByRole("status")).toHaveTextContent("45");
  expect(measure).toHaveBeenCalledOnce();

  view.unmount();
  expect(disconnect).toHaveBeenCalledOnce();
  expect(document.body.querySelector("[aria-hidden]")).toBeNull();
});

test("reads the size again for the first list that opens after the last one closed", () => {
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
  document.documentElement.style.fontSize = "16px";
  render(<Rows />).unmount();
  document.documentElement.style.fontSize = "24px";
  render(<Rows />);
  expect(screen.getByRole("status")).toHaveTextContent("54");
});
