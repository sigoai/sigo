// Input backend interface (ADR-0013). The view relies solely on this interface: single focusable element, keys, paste, and (since SIGO-151) composition input.
// Currently only the hidden textarea backend exists; EditContext etc. can plug in as another implementation once stable across browsers.

/** Bounding rect of the cursor cell inside the view root element (CSS pixels). */
export interface CaretRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

/** IME preedit string. selection is the highlighted clause inside the preedit string (UTF-16 indices; start === end indicates a caret only). */
export interface Preedit {
  readonly text: string;
  readonly selectionStart: number;
  readonly selectionEnd: number;
}

/** The backend normalizes browser events and hands them to the view. Returning true means the view handled it (backend calls preventDefault accordingly). */
export interface InputSink {
  /** Key event outside composition. Keys during composition do not enter here. */
  key(event: KeyboardEvent): boolean;
  /** Key release for a forwarded press may still arrive during composition (for kitty event types). */
  keyUp?(event: KeyboardEvent): void;
  /** Clipboard text (already extracted from text/plain). */
  paste(text: string): void;
  /** IME composition started. Subsequent keys belong to composition and do not enter key(). */
  compositionStart(): void;
  /** Preedit string updated (including clause selection range). */
  compositionUpdate(preedit: Preedit): void;
  /** Composition ended (committed or cancelled); when committed, text() is called synchronously immediately after. */
  compositionEnd(): void;
  /** Committed text: from IME commit or text arriving without key encoding (emoji picker, dictation). Called once per segment. */
  text(data: string): void;
}

export interface InputBackend {
  /** Single focusable element; all focus requests on the view land here. */
  readonly element: HTMLElement;
  focus(): void;
  blur(): void;
  cancelComposition?(): void;
  hasFocus(): boolean;
  /** IME composition state maintained from composition events, without relying on keyboard event flags that may be missing. */
  isComposing(): boolean;
  /** Called after cursor cell moves, writes, scrolls, resize, or font-size changes; backend positions itself accordingly (candidate window anchor). */
  placeCaret(rect: CaretRect): void;
  /** Called when terminal font changes; input font size matches the terminal so the OS candidate window uses the same line height. */
  setFont(fontFamily: string, fontSize: number): void;
  dispose(): void;
}

export interface InputBackendOptions {
  /** Mount the backend element here (view root element, position: relative). */
  parent: HTMLElement;
  /** Accessible label for screen readers. */
  label: string;
  sink: InputSink;
}

export type CreateInputBackend = (options: InputBackendOptions) => InputBackend;
