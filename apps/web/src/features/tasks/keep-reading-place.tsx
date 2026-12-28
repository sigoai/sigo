import { PureComponent, createRef, type ReactNode } from "react";

/** Before this, nobody has started to read: the page may still settle. */
export const READING_STARTS_MS = 500;

interface Place {
  readonly scroller: Element;
  readonly element: Element;
  readonly top: number;
  /** Whether the page must make room to keep the place, also when it has nothing left to scroll. */
  readonly firm: boolean;
}

/**
 * Keeps what a person reads or writes where it is when lines come in above it. WebKit has no scroll
 * anchoring, and Chromium has none at the top of a page or when the page is too short to scroll.
 *
 * It holds the field with the focus, else the first comment on the screen, else the first line. Changes
 * that do not come through `children`, such as a field that opens, are the person's own and are left alone.
 */
export class KeepReadingPlace extends PureComponent<{
  readonly children: ReactNode;
  /** Selects the element that scrolls. */
  readonly within: string;
  /** What is held, first choice first. */
  readonly hold: readonly string[];
}> {
  readonly #root = createRef<HTMLDivElement>();
  #openedAt = 0;
  #room = 0;

  override componentDidMount(): void {
    this.#openedAt = performance.now();
  }

  override getSnapshotBeforeUpdate(): Place | null {
    const root = this.#root.current;
    const scroller = root?.closest(this.props.within);
    if (!root || !scroller) return null;
    const writing = root.contains(document.activeElement);
    if (
      !writing &&
      scroller.scrollTop === 0 &&
      performance.now() - this.#openedAt < READING_STARTS_MS
    )
      return null;

    const view = scroller.getBoundingClientRect();
    const isOnScreen = (element: Element) => {
      const { top, bottom } = element.getBoundingClientRect();
      return bottom > view.top && top < view.bottom;
    };
    const field = document.activeElement?.closest("[data-slot='comment-composer']");
    if (field && root.contains(field) && isOnScreen(field))
      return { scroller, element: field, top: field.getBoundingClientRect().top, firm: false };
    for (const selector of this.props.hold) {
      const element = [...root.querySelectorAll(selector)].find(isOnScreen);
      if (element)
        return { scroller, element, top: element.getBoundingClientRect().top, firm: true };
    }
    return null;
  }

  override componentDidUpdate(_props: unknown, _state: unknown, place: Place | null): void {
    const root = this.#root.current;
    if (!root || !place?.element.isConnected) return;
    const { scroller, element, top, firm } = place;
    const moved = () => element.getBoundingClientRect().top - top;
    if (Math.abs(moved()) < 1) return;
    scroller.scrollTop += moved();
    const missing = moved();
    if (!firm || missing < 1) return;
    // The page is too short to scroll that far: add more room than it can take, then what is left over goes.
    this.#setRoom(root, this.#room + scroller.clientHeight + missing);
    scroller.scrollTop += missing;
    const unused = scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop;
    this.#setRoom(root, this.#room - unused);
  }

  #setRoom(root: HTMLElement, room: number): void {
    this.#room = room;
    root.style.paddingBottom = `${room}px`;
  }

  override render(): ReactNode {
    return <div ref={this.#root}>{this.props.children}</div>;
  }
}
