// Shared frame clock for In progress braille spinners (ADR-0049 section 7, decision 0008).
// Every subscribed spinner shows the same frame and advances on the same tick, so N spinners cost one composited frame per tick
// instead of N staggered ones. The clock runs only while at least one spinner is subscribed, the page is visible, and the user
// has not asked for reduced motion; it keeps running while the window is merely unfocused so a glance at a background window
// still sees motion. React-free: spinners subscribe their element and read `data-frame` through CSS.

/** Frames in one braille spinner cycle (U+280B, U+2819, U+2839, U+2838, U+283C, U+2834, U+2826, U+2827, U+2807, U+280F). */
export const SPINNER_FRAMES = 10;
/** Milliseconds per frame: 3 frames per second, measured as the lowest rate that still reads as continuous motion at a glance. */
export const SPINNER_FRAME_MS = 333;

const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";

export interface SpinnerClock {
  /** Show the shared frame on `element` (as `data-frame`) until the returned function is called. */
  subscribe(element: HTMLElement): () => void;
}

/** `doc` is resolved on the first subscription so the module stays importable during server prerender (no `document`). */
export function createSpinnerClock(getDocument: () => Document = () => document): SpinnerClock {
  const elements = new Set<HTMLElement>();
  let doc: Document | undefined;
  let reducedMotion: MediaQueryList | undefined;
  let frame = 0;
  let timer: ReturnType<typeof setInterval> | undefined;

  function tick() {
    frame = (frame + 1) % SPINNER_FRAMES;
    const value = String(frame);
    for (const element of elements) element.dataset.frame = value;
  }

  function sync() {
    const run = elements.size > 0 && !doc?.hidden && !reducedMotion?.matches;
    if (run && timer === undefined) timer = setInterval(tick, SPINNER_FRAME_MS);
    if (!run && timer !== undefined) {
      clearInterval(timer);
      timer = undefined;
    }
  }

  function listen() {
    doc ??= getDocument();
    reducedMotion ??= doc.defaultView?.matchMedia?.(REDUCED_MOTION);
    doc.addEventListener("visibilitychange", sync);
    reducedMotion?.addEventListener("change", sync);
  }

  function unlisten() {
    doc?.removeEventListener("visibilitychange", sync);
    reducedMotion?.removeEventListener("change", sync);
  }

  return {
    subscribe(element) {
      element.dataset.frame = String(frame);
      if (elements.size === 0) listen();
      elements.add(element);
      sync();
      return () => {
        if (!elements.delete(element)) return;
        if (elements.size === 0) unlisten();
        sync();
      };
    },
  };
}

/** Window-wide clock shared by every In progress spinner. */
export const spinnerClock: SpinnerClock = createSpinnerClock();
