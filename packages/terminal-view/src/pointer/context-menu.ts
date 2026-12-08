// Context menu: use the browser's native menu without building a custom DOM menu or adding a second focusable element.
// On right-click down, temporarily move the single hidden textarea under the pointer, populate it with selected text and select all,
// so the browser offers functional "Copy / Paste"; Paste from the menu flows through the textarea's normal paste handler.
// On the first keydown, mousedown, paste, copy, or blur after the menu closes, restore the textarea to the cursor cell and clear it,
// keeping focus on this single textarea (same approach as xterm.js moveTextAreaUnderMouseCursor).

export interface ContextMenuPrepOptions {
  root: HTMLElement;
  input: HTMLElement;
  restoreCaret: () => void;
}

const MENU_STYLE = ["left", "top", "width", "height", "zIndex", "pointerEvents"] as const;
type SavedStyle = Record<(typeof MENU_STYLE)[number], string>;

export class ContextMenuPrep {
  readonly #root: HTMLElement;
  readonly #input: HTMLElement;
  readonly #restoreCaret: () => void;
  #saved: SavedStyle | null = null;

  constructor({ root, input, restoreCaret }: ContextMenuPrepOptions) {
    this.#root = root;
    this.#input = input;
    this.#restoreCaret = restoreCaret;
  }

  get active(): boolean {
    return this.#saved !== null;
  }

  prepare(event: MouseEvent, selectedText: string): void {
    const input = this.#input;
    if (!(input instanceof HTMLTextAreaElement)) return;
    if (!this.#saved) {
      const style = input.style;
      this.#saved = {
        left: style.left,
        top: style.top,
        width: style.width,
        height: style.height,
        zIndex: style.zIndex,
        pointerEvents: style.pointerEvents,
      };
      this.#listen();
    }
    const rect = this.#root.getBoundingClientRect();
    // Cover the pointer position with the textarea so the subsequent contextmenu hits it and the browser offers editable element actions.
    Object.assign(input.style, {
      left: `${event.clientX - rect.left - 10}px`,
      top: `${event.clientY - rect.top - 10}px`,
      width: "20px",
      height: "20px",
      zIndex: "1000",
      pointerEvents: "auto",
    } satisfies Partial<CSSStyleDeclaration>);
    input.value = selectedText;
    input.focus({ preventScroll: true });
    input.select();
  }

  /** Menu closed (or superseded by another action): move the textarea back to the cursor cell, clear its value, keep focus. */
  restore = (): void => {
    const saved = this.#saved;
    const input = this.#input;
    if (!saved || !(input instanceof HTMLTextAreaElement)) return;
    this.#saved = null;
    this.#unlisten();
    Object.assign(input.style, saved);
    input.value = "";
    this.#restoreCaret();
  };

  dispose(): void {
    this.restore();
  }

  #onDocumentMouseDown = (event: MouseEvent) => {
    // Another right-click is handled by prepare; any other mousedown means the menu closed.
    if (event.button !== 2) this.restore();
  };

  // Restore after paste/copy so the textarea's own handlers read the current content first.
  #restoreSoon = () => {
    queueMicrotask(this.restore);
  };

  #listen() {
    const doc = this.#root.ownerDocument;
    doc.addEventListener("mousedown", this.#onDocumentMouseDown, true);
    this.#input.addEventListener("keydown", this.restore);
    this.#input.addEventListener("blur", this.restore);
    this.#input.addEventListener("paste", this.#restoreSoon);
    this.#input.addEventListener("copy", this.#restoreSoon);
    this.#input.addEventListener("cut", this.#restoreSoon);
  }

  #unlisten() {
    const doc = this.#root.ownerDocument;
    doc.removeEventListener("mousedown", this.#onDocumentMouseDown, true);
    this.#input.removeEventListener("keydown", this.restore);
    this.#input.removeEventListener("blur", this.restore);
    this.#input.removeEventListener("paste", this.#restoreSoon);
    this.#input.removeEventListener("copy", this.#restoreSoon);
    this.#input.removeEventListener("cut", this.#restoreSoon);
  }
}
