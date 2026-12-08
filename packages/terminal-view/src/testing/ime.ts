// IME driver for Seam A: Chromium uses real CDP composition (Input.imeSetComposition / Input.insertText);
// WebKit has no CDP, so dispatch synthetic composition / input / keydown in Safari event order.
/// <reference types="@vitest/browser-playwright" />
// ^ Import provider types so cdp() includes Playwright CDPSession send signatures.
import { cdp, server } from "vitest/browser";

import type { Mounted } from "./fixture.ts";

export const isChromium: boolean = server.browser === "chromium";

function focusedInput(): HTMLElement {
  const target = document.activeElement;
  if (!(target instanceof HTMLElement)) throw new Error("No focused input element");
  return target;
}

function dispatchComposition(type: string, data: string) {
  focusedInput().dispatchEvent(new CompositionEvent(type, { bubbles: true, data }));
}

function dispatchInput(inputType: string, data: string | null, isComposing: boolean) {
  focusedInput().dispatchEvent(
    new InputEvent("input", { bubbles: true, composed: true, inputType, data, isComposing }),
  );
}

/** Synthetic keydown; returns whether it was canceled (preventDefault called when handled by view). */
export function dispatchKey(key: string, keyCode: number, isComposing: boolean): boolean {
  // Include real code: IME-intercepted keys still carry a physical key code in Safari, so encoders must not skip them due to missing code.
  const event = new KeyboardEvent("keydown", {
    bubbles: true,
    cancelable: true,
    key,
    code: key === "Process" ? "KeyN" : key,
    keyCode,
    isComposing,
  });
  focusedInput().dispatchEvent(event);
  return event.defaultPrevented;
}

let syntheticComposing = false;

/**
 * Composition update: start or rewrite preedit string. `selection` is the IME-selected clause (offsets relative to preedit string).
 * On WebKit, Safari order is: keydown 229 -> compositionstart (first) -> compositionupdate -> input.
 */
export async function compose(
  text: string,
  selection?: { start: number; end: number },
): Promise<void> {
  if (isChromium) {
    await cdp().send("Input.imeSetComposition", {
      text,
      selectionStart: selection?.start ?? text.length,
      selectionEnd: selection?.end ?? text.length,
    });
    return;
  }
  dispatchKey("Process", 229, syntheticComposing);
  if (!syntheticComposing) {
    syntheticComposing = true;
    dispatchComposition("compositionstart", "");
  }
  dispatchComposition("compositionupdate", text);
  dispatchInput("insertCompositionText", text, true);
}

/**
 * Candidate commit. On WebKit, Safari order is: compositionupdate -> input(insertCompositionText) ->
 * compositionend -> Enter keydown arriving after compositionend (keyCode 229, isComposing=false).
 */
export async function commit(text: string): Promise<void> {
  if (isChromium) {
    await cdp().send("Input.insertText", { text });
    return;
  }
  dispatchComposition("compositionupdate", text);
  dispatchInput("insertCompositionText", text, true);
  syntheticComposing = false;
  dispatchComposition("compositionend", text);
  dispatchKey("Enter", 229, false);
}

/** Cancel composition (Esc clears preedit string). */
export async function cancel(): Promise<void> {
  if (isChromium) {
    await cdp().send("Input.imeSetComposition", { text: "", selectionStart: 0, selectionEnd: 0 });
    return;
  }
  dispatchInput("deleteCompositionText", null, true);
  syntheticComposing = false;
  dispatchComposition("compositionend", "");
}

export function resetSyntheticIme(): void {
  syntheticComposing = false;
}

export interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Bounding rect of the currently focused input element relative to screen container top-left (anchor for OS candidate window), rounded to pixels (cell sizes are integers). */
export function focusedInputRect(mounted: Mounted): Rect {
  const screen = mounted.renderer.container;
  if (!screen) throw new Error("View has no screen container");
  const origin = screen.getBoundingClientRect();
  const rect = focusedInput().getBoundingClientRect();
  return {
    left: Math.round(rect.left - origin.left),
    top: Math.round(rect.top - origin.top),
    width: Math.round(rect.width),
    height: Math.round(rect.height),
  };
}

/** Bounding rect of cell at column `col`, row `row` relative to screen container top-left. */
export function cellRect(mounted: Mounted, col: number, row: number): Rect {
  const { width, height } = mounted.view.cellSize;
  return { left: col * width, top: row * height, width, height };
}
