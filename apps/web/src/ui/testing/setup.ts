/**
 * Browser stubs for testing public interfaces of web components.
 *
 * jsdom lacks several browser APIs required by Radix overlays; only minimal behavior is polyfilled
 * here without simulating visuals or layout. Tests render real components via
 * `@testing-library/react` and assert roles, focus, keyboard navigation, and callbacks.
 */
import "@testing-library/jest-dom/vitest";
import { cleanup, configure } from "@testing-library/react";
import { afterEach } from "vitest";

import { skipAnimationsInTests } from "../motion/testing.ts";

skipAnimationsInTests();

// findBy* / waitFor wait on conditions (DOM mutations or polling) and return immediately once satisfied.
// The default 1s cap acts as a shorter second wall clock under the 15s test timeout (see vitest.config.ts) and flakes under load (SIGO-307);
// keep it strictly as a hang guard inside the test timeout so it fails first with the latest assertion.
configure({ asyncUtilTimeout: 12_000 });

afterEach(() => {
  cleanup();
});

// Node-environment tests (`// @vitest-environment node`, DOM-free policy modules) have no browser globals to stub.
if (typeof window !== "undefined") installBrowserStubs();

function installBrowserStubs() {
  if (!window.matchMedia) {
    window.matchMedia = (query: string) =>
      ({
        matches: false,
        media: query,
        onchange: null,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        addListener: () => undefined,
        removeListener: () => undefined,
        dispatchEvent: () => false,
      }) as MediaQueryList;
  }

  class TestResizeObserver implements ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  }

  globalThis.ResizeObserver ??= TestResizeObserver;

  Element.prototype.scrollIntoView ??= () => undefined;
  Element.prototype.scrollTo ??= () => undefined;
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.setPointerCapture ??= () => undefined;
  Element.prototype.releasePointerCapture ??= () => undefined;

  // ProseMirror / Tiptap calls `getClientRects` on Range and Element nodes during selection updates; jsdom lacks layout rects.
  const emptyRect = () => new DOMRect(0, 0, 0, 0);
  const emptyRectList = (): DOMRectList => {
    const list = [] as unknown as DOMRectList;
    list.item = () => null;
    return list;
  };
  if (typeof Range !== "undefined") {
    Range.prototype.getClientRects ??= emptyRectList;
    Range.prototype.getBoundingClientRect ??= emptyRect;
  }
  Element.prototype.getClientRects ??= emptyRectList;
  if (typeof Text !== "undefined") {
    (Text.prototype as unknown as { getClientRects?: () => DOMRectList }).getClientRects ??=
      emptyRectList;
  }

  // input-otp uses elementFromPoint to manage hidden input focus/scroll behavior; jsdom does not implement layout.
  if (!document.elementFromPoint) {
    document.elementFromPoint = () => null;
  }

  if (!globalThis.PointerEvent) {
    class TestPointerEvent extends MouseEvent {
      readonly pointerId: number;
      readonly pointerType: string;
      readonly isPrimary: boolean;

      constructor(type: string, init: PointerEventInit = {}) {
        super(type, init);
        this.pointerId = init.pointerId ?? 1;
        this.pointerType = init.pointerType ?? "mouse";
        this.isPrimary = init.isPrimary ?? true;
      }
    }
    globalThis.PointerEvent = TestPointerEvent as typeof PointerEvent;
  }
}
