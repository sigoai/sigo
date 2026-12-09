// Divider accent line state for the natively drawn chrome (SIGO-529, SIGO-352): the canvas draws the line on hover, drag, and keyboard focus
// with the same `instant` opacity fade as the DOM line it replaces (`.layout-divider::after` in styles.css), tracked from pointer and focus
// events and `aria-disabled` (resizing is disabled while a layout write is pending) instead of reading the pseudo-element's computed style.
// React-free.
import { MOTION_DURATION } from "@sigo/design-tokens";

/** Fade duration of the accent line (`transition: opacity var(--duration-instant)` on `.layout-divider::after`). */
const FADE_MS = MOTION_DURATION.instant.value;

interface Accent {
  hover: boolean;
  focus: boolean;
  drag: boolean;
  /** Opacity at `start` and the target it fades toward. */
  from: number;
  to: number;
  start: number;
  readonly detach: () => void;
}

function disabled(element: HTMLElement): boolean {
  return element.getAttribute("aria-disabled") === "true";
}

function reducedMotion(): boolean {
  return window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
}

/** Tracks every registered divider's accent opacity; `onChange` runs when a line starts fading in or out. */
export class DividerAccents {
  readonly #accents = new Map<HTMLElement, Accent>();
  readonly #onChange: () => void;

  constructor(onChange: () => void) {
    this.#onChange = onChange;
  }

  #opacity(accent: Accent, now: number): number {
    const span = reducedMotion() ? 0 : FADE_MS;
    const progress = span ? Math.min(1, Math.max(0, (now - accent.start) / span)) : 1;
    return accent.from + (accent.to - accent.from) * progress;
  }

  #update(element: HTMLElement, accent: Accent) {
    const target = (accent.hover || accent.focus || accent.drag) && !disabled(element) ? 1 : 0;
    if (target === accent.to) return;
    const now = performance.now();
    accent.from = this.#opacity(accent, now);
    accent.to = target;
    accent.start = now;
    if (element.isConnected) this.#onChange();
  }

  /** Start tracking a divider element (idempotent). */
  attach(element: HTMLElement): void {
    if (this.#accents.has(element)) return;
    const set = (key: "hover" | "focus" | "drag", value: boolean) => {
      const accent = this.#accents.get(element);
      if (!accent || accent[key] === value) return;
      accent[key] = value;
      this.#update(element, accent);
    };
    // While dragging, pointer capture retargets boundary events to the divider, which also moves under the pointer: keep the hover state from
    // the press (the pointer was on the divider). If the pointer ends up elsewhere, the browser sends `pointerleave` once the capture is released.
    const release = () => {
      document.removeEventListener("pointerup", release, true);
      document.removeEventListener("pointercancel", release, true);
      const accent = this.#accents.get(element);
      if (!accent?.drag) return;
      accent.hover = true;
      set("drag", false);
    };
    const onEnter = () => set("hover", true);
    const onLeave = () => {
      if (!this.#accents.get(element)?.drag) set("hover", false);
    };
    const onFocus = () => set("focus", element.matches(":focus-visible"));
    const onBlur = () => set("focus", false);
    const onDown = (event: PointerEvent) => {
      if (event.button !== 0) return;
      set("drag", true);
      document.addEventListener("pointerup", release, true);
      document.addEventListener("pointercancel", release, true);
    };
    element.addEventListener("pointerenter", onEnter);
    element.addEventListener("pointerleave", onLeave);
    element.addEventListener("focus", onFocus);
    element.addEventListener("blur", onBlur);
    element.addEventListener("pointerdown", onDown);
    const toggled = new MutationObserver(() => {
      const accent = this.#accents.get(element);
      if (accent) this.#update(element, accent);
    });
    toggled.observe(element, { attributes: true, attributeFilter: ["aria-disabled"] });
    this.#accents.set(element, {
      hover: element.matches(":hover"),
      focus: element.matches(":focus-visible"),
      drag: false,
      from: 0,
      to: 0,
      start: 0,
      detach: () => {
        toggled.disconnect();
        element.removeEventListener("pointerenter", onEnter);
        element.removeEventListener("pointerleave", onLeave);
        element.removeEventListener("focus", onFocus);
        element.removeEventListener("blur", onBlur);
        element.removeEventListener("pointerdown", onDown);
        release();
      },
    });
    const accent = this.#accents.get(element);
    if (accent && (accent.hover || accent.focus) && !disabled(element)) {
      accent.to = 1;
      accent.from = 1;
    }
  }

  detach(element: HTMLElement): void {
    this.#accents.get(element)?.detach();
    this.#accents.delete(element);
  }

  /** Current accent opacity of a divider (0 when untracked). */
  opacity(element: HTMLElement, now = performance.now()): number {
    const accent = this.#accents.get(element);
    return accent ? this.#opacity(accent, now) : 0;
  }

  /** Whether any line is still fading. */
  fading(now = performance.now()): boolean {
    for (const accent of this.#accents.values())
      if (this.#opacity(accent, now) !== accent.to) return true;
    return false;
  }

  dispose(): void {
    for (const accent of this.#accents.values()) accent.detach();
    this.#accents.clear();
  }
}
