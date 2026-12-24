import { writeFile } from "node:fs/promises";

import type { Locator, Page, TestInfo } from "@playwright/test";

interface SwipeSample {
  /** Real milliseconds since the recording began. */
  readonly at: number;
  /** An input event, or `sample` for a reading between events. */
  readonly type: string;
  readonly scrollLeft: number;
  readonly scrollWidth: number;
  readonly clientWidth: number;
  /** Moves only when the browser draws a frame. */
  readonly frameTime: number | null;
  readonly x?: number;
  readonly target?: string;
  readonly cancelable?: boolean;
  defaultPrevented?: boolean;
}

interface RecorderWindow {
  swipeRecording?: { readonly samples: SwipeSample[]; stop(): void };
}

const EVENTS = [
  "pointerdown",
  "pointermove",
  "pointerup",
  "pointercancel",
  "touchstart",
  "touchmove",
  "touchend",
  "touchcancel",
  "contextmenu",
  "scroll",
];

/**
 * Records what a touch swipe over `scroller` does, for a failure that only a CI machine shows. Call it
 * before `page.clock.install()`: it keeps the real timers. Its listeners are passive, so they cannot
 * change how the browser handles the swipe.
 */
export async function recordSwipe(page: Page, scroller: Locator) {
  await scroller.evaluate((node, events) => {
    const now = performance.now.bind(performance);
    const begin = now();
    const samples: SwipeSample[] = [];
    const read = () => ({
      at: Math.round(now() - begin),
      scrollLeft: node.scrollLeft,
      scrollWidth: node.scrollWidth,
      clientWidth: node.clientWidth,
      frameTime: Number(document.timeline.currentTime ?? 0),
    });
    // A message arrives after every listener ran, also while the page's timers stand still.
    const handled = new MessageChannel();
    const waiting: { event: Event; sample: SwipeSample }[] = [];
    handled.port1.addEventListener("message", () => {
      const next = waiting.shift();
      if (next) next.sample.defaultPrevented = next.event.defaultPrevented;
    });
    handled.port1.start();
    const onEvent = (event: Event) => {
      const point =
        event instanceof TouchEvent
          ? event.changedTouches[0]
          : event instanceof PointerEvent
            ? event
            : undefined;
      const target = event.target;
      const sample: SwipeSample = {
        ...read(),
        type: event.type,
        ...(point && { x: Math.round(point.clientX) }),
        target:
          target instanceof Element
            ? `${target.tagName} ${target.getAttribute("class") ?? ""}`.slice(0, 120)
            : "document",
        cancelable: event.cancelable,
      };
      samples.push(sample);
      waiting.push({ event, sample });
      handled.port2.postMessage(null);
    };
    for (const type of events)
      window.addEventListener(type, onEvent, { capture: true, passive: true });
    const stopTimer = clearInterval;
    const timer = setInterval(() => samples.push({ ...read(), type: "sample" }), 16);
    (window as RecorderWindow).swipeRecording = {
      samples,
      stop() {
        stopTimer(timer);
        for (const type of events) window.removeEventListener(type, onEvent, { capture: true });
      },
    };
  }, EVENTS);

  return {
    /** Ends the recording and drops it. */
    async stop() {
      await page.evaluate(() => (window as RecorderWindow).swipeRecording?.stop());
    },
    /** Attaches the recording, and what lies under the finger, to a failed test. */
    async attach(testInfo: TestInfo, point: { readonly x: number; readonly y: number }) {
      const seen = await page.evaluate(({ x, y }) => {
        const recording = (window as RecorderWindow).swipeRecording;
        recording?.stop();
        const ancestors = [];
        for (let node = document.elementFromPoint(x, y); node; node = node.parentElement) {
          const { touchAction, overflowX, pointerEvents, position } = getComputedStyle(node);
          ancestors.push({
            element: `${node.tagName} ${node.getAttribute("class") ?? ""}`.slice(0, 120),
            touchAction,
            overflowX,
            pointerEvents,
            position,
            scrollWidth: node.scrollWidth,
            clientWidth: node.clientWidth,
          });
        }
        return {
          window: { innerWidth, innerHeight, devicePixelRatio, scale: visualViewport?.scale },
          maxTouchPoints: navigator.maxTouchPoints,
          ancestors,
          samples: recording?.samples,
        };
      }, point);
      const path = testInfo.outputPath("swipe.json");
      await writeFile(path, JSON.stringify({ point, ...seen }, null, 1));
      await testInfo.attach("swipe", { path, contentType: "application/json" });
    },
  };
}
