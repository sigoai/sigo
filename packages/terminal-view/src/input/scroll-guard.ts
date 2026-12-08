// Lock scroll positions of the page and ancestor scroll containers during composition.
// Browsers scroll the caret into view when input content changes; when the cursor cell is in a narrow pane or off-page, typing pinyin would make the page or pane jump.
// Record scroll positions of window and ancestors when composition starts, and immediately restore them whenever they scroll during composition (scroll events fire before paint, so no flicker occurs).

interface Saved {
  readonly target: Element | Window;
  readonly left: number;
  readonly top: number;
}

function snapshot(element: Element): Saved[] {
  const saved: Saved[] = [];
  for (let node = element.parentElement; node; node = node.parentElement) {
    if (
      node.scrollLeft !== 0 ||
      node.scrollTop !== 0 ||
      node.scrollWidth > node.clientWidth ||
      node.scrollHeight > node.clientHeight
    ) {
      saved.push({ target: node, left: node.scrollLeft, top: node.scrollTop });
    }
  }
  const view = element.ownerDocument.defaultView;
  if (view) saved.push({ target: view, left: view.scrollX, top: view.scrollY });
  return saved;
}

function restore(saved: readonly Saved[]) {
  for (const { target, left, top } of saved) {
    if ("scrollX" in target) {
      if (target.scrollX !== left || target.scrollY !== top) target.scrollTo(left, top);
    } else if (target.scrollLeft !== left || target.scrollTop !== top) {
      target.scrollLeft = left;
      target.scrollTop = top;
    }
  }
}

export class ScrollGuard {
  readonly #element: Element;
  #saved: Saved[] | null = null;

  constructor(element: Element) {
    this.#element = element;
  }

  /** Composition start: record scroll positions and start guarding. */
  lock(): void {
    if (this.#saved) return;
    this.#saved = snapshot(this.#element);
    this.#element.ownerDocument.defaultView?.addEventListener("scroll", this.#onScroll, {
      capture: true,
      passive: true,
    });
  }

  /** Restore immediately (called right after input content changes). */
  restore(): void {
    if (this.#saved) restore(this.#saved);
  }

  /** Composition end: stop guarding. */
  unlock(): void {
    if (!this.#saved) return;
    this.#saved = null;
    this.#element.ownerDocument.defaultView?.removeEventListener("scroll", this.#onScroll, {
      capture: true,
    });
  }

  #onScroll = () => {
    this.restore();
  };
}
