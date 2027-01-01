import { act, fireEvent } from "@testing-library/react";
import { onTestFinished } from "vitest";

/** jsdom draws nothing. Every element gets this height on the screen, and this height of what is in it. */
export function giveTextRoom({ shown, whole }: { readonly shown: number; readonly whole: number }) {
  const { prototype } = Element;
  const before = ["clientHeight", "scrollHeight"].map(
    (name) => [name, Object.getOwnPropertyDescriptor(prototype, name)] as const,
  );
  Object.defineProperty(prototype, "clientHeight", { configurable: true, get: () => shown });
  Object.defineProperty(prototype, "scrollHeight", { configurable: true, get: () => whole });
  onTestFinished(() => {
    for (const [name, descriptor] of before)
      if (descriptor) Object.defineProperty(prototype, name, descriptor);
  });
}

/** Scrolls the text of the one open card. */
export function scrollTextTo(top: number) {
  const text = document.querySelector('[data-slot="card-reading"]');
  if (!text) throw new Error("No card shows a text to read.");
  act(() => {
    text.scrollTop = top;
    fireEvent.scroll(text);
  });
}
