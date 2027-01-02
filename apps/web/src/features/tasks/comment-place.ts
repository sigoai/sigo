// Where a comment stands on the page of its Task.

const SCROLLER = "[data-slot='task-detail-scroll']";
/** How much of a comment, its first line, has to be on the screen for a person to see it. */
const FIRST_LINE_PX = 28;
const MARGIN_PX = 16;

export type CommentPosition = "above" | "seen" | "below";

export function scrollerOf(root: Element): Element | null {
  return root.closest(SCROLLER);
}

/** The comment, or its thread when the thread does not draw it. */
export function findComment(root: Element, id: string, threadId?: string): HTMLElement | null {
  const comment = root.querySelector<HTMLElement>(`[data-comment-id="${CSS.escape(id)}"]`);
  if (comment || threadId === undefined) return comment;
  return root.querySelector<HTMLElement>(`[data-thread-id="${CSS.escape(threadId)}"]`);
}

/**
 * Where a comment stands in the window of its page, or undefined when it is not drawn. A page that nobody
 * sees has such places too: `usePageOnScreen` tells.
 */
export function commentPosition(root: Element, id: string): CommentPosition | undefined {
  const scroller = scrollerOf(root);
  const view = scroller?.getBoundingClientRect();
  const box = findComment(root, id)?.getBoundingClientRect();
  if (!view || !box || view.height === 0) return undefined;
  // The next step lies over the end of the page.
  const covered = scroller
    ? Number.parseFloat(getComputedStyle(scroller).scrollPaddingBottom) || 0
    : 0;
  if (box.top + FIRST_LINE_PX > view.bottom - covered) return "below";
  return box.bottom - FIRST_LINE_PX < view.top ? "above" : "seen";
}

/** Moves the focus to a comment, so that the keyboard and a screen reader go on from there. */
export function focusComment(element: HTMLElement): void {
  element.tabIndex = -1;
  element.focus({ preventScroll: true });
}

/** What a person does with a page that then no longer moves by itself. */
export const TAKES_OVER = ["wheel", "touchstart", "pointerdown", "keydown"] as const;

/**
 * Brings a comment into the middle of the page and keeps it there while the lines around it still
 * load, until the person does anything or `ms` have passed.
 */
export function holdInView(element: HTMLElement, ms: number): () => void {
  const scroller = scrollerOf(element);
  if (!scroller) return () => undefined;

  const place = () => {
    const view = scroller.getBoundingClientRect();
    const box = element.getBoundingClientRect();
    const room = (view.height - box.height) / 2;
    // The start of a comment that is longer than the window comes first.
    scroller.scrollTop += box.top - view.top - Math.max(room, MARGIN_PX);
  };
  const observer = new ResizeObserver(place);
  const timer = setTimeout(release, ms);
  function release() {
    clearTimeout(timer);
    observer.disconnect();
    for (const type of TAKES_OVER) window.removeEventListener(type, release, true);
  }

  place();
  // The column of the page stays as high as the window while its sections grow out of it.
  for (const content of scroller.querySelectorAll(":scope > *, :scope > * > *"))
    observer.observe(content);
  observer.observe(scroller);
  for (const type of TAKES_OVER)
    window.addEventListener(type, release, { capture: true, passive: true });
  return release;
}
