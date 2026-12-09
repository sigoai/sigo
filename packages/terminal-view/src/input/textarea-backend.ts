import type { CaretRect, CreateInputBackend, InputBackend } from "./backend.ts";
import { ScrollGuard } from "./scroll-guard.ts";

// Hidden textarea backend: transparent and invisible, yet kept in layout and anchored to the cursor cell (same width/height as the cell, same font size as the terminal),
// so the system IME candidate popup anchors to the bottom edge of the cursor cell.
//
// Composition handling references event ordering analysis from xterm.js CompositionHelper and the Ovis terminal input layer (both MIT),
// implemented independently in this repo. Unlike xterm.js, commits are emitted synchronously in compositionend without setTimeout deferral.
//
// Browser event order (pressing Enter to commit a candidate):
// - Chromium: keydown(229, isComposing) -> compositionupdate -> input(isComposing) -> compositionend
// - Safari: compositionupdate -> input(isComposing) -> compositionend -> keydown(229, isComposing=false),
//   with some versions emitting a trailing input(insertFromComposition, isComposing=false) after compositionend
// Therefore: keyCode 229 is never encoded; duplicate text emitted after compositionend is swallowed so it is sent only once.

/** How a non-composition input event after the latest keydown should be handled. */
type PendingKey =
  /** No pending key: input came from emoji picker, dictation, etc.; emit as committed text. */
  | "none"
  /** keydown 229: IME inserts directly without composition (e.g. Hangul on Safari); also emit as committed text. */
  | "ime"
  /** Unhandled key by view or host: its default insertion is not terminal input; discard it. */
  | "unhandled"
  /**
   * Plain printable key whose encoding waits for the input event: macOS IMEs (Chinese punctuation) substitute the inserted
   * text without composition or keyCode 229, so keydown's `key` (Period) can differ from the inserted text (U+3002 ideographic full stop).
   */
  | { readonly deferred: KeyboardEvent };

export const createTextareaBackend: CreateInputBackend = ({ parent, label, sink }) => {
  const textarea = document.createElement("textarea");
  textarea.setAttribute("aria-label", label);
  textarea.setAttribute("autocomplete", "off");
  textarea.setAttribute("autocorrect", "off");
  textarea.setAttribute("autocapitalize", "off");
  textarea.setAttribute("spellcheck", "false");
  textarea.tabIndex = 0;
  Object.assign(textarea.style, {
    position: "absolute",
    left: "0px",
    top: "0px",
    width: "1px",
    height: "1px",
    margin: "0",
    padding: "0",
    border: "0",
    boxSizing: "border-box",
    outline: "none",
    resize: "none",
    overflow: "hidden",
    whiteSpace: "nowrap",
    opacity: "0",
    color: "transparent",
    background: "transparent",
    caretColor: "transparent",
    pointerEvents: "none",
  } satisfies Partial<CSSStyleDeclaration>);
  parent.append(textarea);
  const scrollGuard = new ScrollGuard(textarea);

  let composing = false;
  let canceled = false;
  /** Caret offset in textarea when composition started; the preedit string starts here. */
  let compositionOffset = 0;
  /** Most recently committed text. Trailing input events with the same text after compositionend are swallowed until the next key or composition. */
  let lastCommit: string | null = null;
  let pendingKey: PendingKey = "none";

  const reset = () => {
    textarea.value = "";
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (textarea.inert) return;
    // Keys during composition (including Esc, Backspace, Enter) only affect composition; keyCode 229 is an IME-reserved key.
    // On Safari, keydown for candidate commit arrives after compositionend with isComposing already false, so 229 identifies it too.
    if (composing || event.isComposing || event.keyCode === 229 || event.key === "Dead") {
      pendingKey = "ime";
      return;
    }
    lastCommit = null;
    // Untrusted (synthetic) events have no default insertion, so a deferred key would never resolve; encode them immediately.
    if (event.isTrusted && isPlainPrintable(event)) {
      pendingKey = { deferred: event };
      event.stopPropagation();
      return;
    }
    if (sink.key(event)) {
      pendingKey = "none";
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    pendingKey = "unhandled";
  };

  const onKeyUp = (event: KeyboardEvent) => {
    // The view only emits keyUp for forwarded keydowns; physical keys may have been held before composition started.
    sink.keyUp?.(event);
  };

  const onPaste = (event: ClipboardEvent) => {
    if (textarea.inert) return;
    event.preventDefault();
    event.stopPropagation();
    sink.paste(event.clipboardData?.getData("text/plain") ?? "");
  };

  const onCompositionStart = () => {
    composing = true;
    pendingKey = "none";
    canceled = false;
    lastCommit = null;
    compositionOffset = textarea.selectionStart;
    scrollGuard.lock();
    sink.compositionStart();
  };

  /** Preedit text comes from event data; when textarea holds the same text, segment selection is taken from its selection range. */
  const updatePreedit = (text: string) => {
    const inTextarea = textarea.value.slice(compositionOffset);
    const selected =
      inTextarea === text
        ? {
            selectionStart: clamp(textarea.selectionStart - compositionOffset, text.length),
            selectionEnd: clamp(textarea.selectionEnd - compositionOffset, text.length),
          }
        : { selectionStart: text.length, selectionEnd: text.length };
    sink.compositionUpdate({ text, ...selected });
  };

  let preeditText = "";
  const onCompositionUpdate = (event: CompositionEvent) => {
    if (canceled) return;
    if (!composing) onCompositionStart();
    preeditText = event.data;
    updatePreedit(preeditText);
  };

  const finishComposition = (committed: string) => {
    if (!composing) return;
    composing = false;
    preeditText = "";
    reset();
    scrollGuard.restore();
    scrollGuard.unlock();
    pendingKey = "none";
    sink.compositionEnd();
    if (committed) {
      lastCommit = committed;
      sink.text(committed);
    }
  };
  const onCompositionEnd = (event: CompositionEvent) => {
    if (canceled) lastCommit = event.data;
    else finishComposition(event.data);
  };

  const onInput = (event: Event) => {
    const input = event instanceof InputEvent ? event : null;
    if (composing || input?.isComposing) {
      // Composing: wait for textarea update before reading segment selection.
      scrollGuard.restore();
      if (composing && preeditText) updatePreedit(preeditText);
      return;
    }
    const data = input?.data ?? textarea.value;
    const inputType = input?.inputType ?? "insertText";
    reset();
    if (lastCommit !== null && (data === lastCommit || inputType === "deleteCompositionText")) {
      // Trailing committed text after compositionend (e.g. Safari insertFromComposition); already sent once.
      if (data === lastCommit) lastCommit = null;
      return;
    }
    // Drop canceled composition events; if the host re-emits the same string as plain insertText after compositionend,
    // lastCommit above deduplicates it. Standalone insertions like dictation do not require a prior keydown.
    if (canceled && inputType.includes("Composition")) return;
    const fromKey = pendingKey;
    pendingKey = "none";
    if (fromKey === "unhandled" || !inputType.startsWith("insert") || !data) return;
    if (typeof fromKey === "object") {
      // Inserted text matches the key: encode it as a key press (kitty reporting, legacy editing). Otherwise an IME
      // replaced it, so send what was actually inserted.
      if (data === fromKey.deferred.key) sink.key(fromKey.deferred);
      else sink.text(data);
      return;
    }
    sink.text(data);
  };

  textarea.addEventListener("keydown", onKeyDown);
  textarea.addEventListener("keyup", onKeyUp);
  textarea.addEventListener("paste", onPaste);
  textarea.addEventListener("compositionstart", onCompositionStart);
  textarea.addEventListener("compositionupdate", onCompositionUpdate);
  textarea.addEventListener("compositionend", onCompositionEnd);
  textarea.addEventListener("input", onInput);

  const backend: InputBackend = {
    element: textarea,
    focus() {
      textarea.focus({ preventScroll: true });
    },
    blur() {
      textarea.blur();
    },
    cancelComposition() {
      if (composing) canceled = true;
      finishComposition("");
    },
    hasFocus() {
      return textarea.ownerDocument.activeElement === textarea;
    },
    isComposing() {
      return composing;
    },
    placeCaret(rect: CaretRect) {
      textarea.style.left = `${rect.left}px`;
      textarea.style.top = `${rect.top}px`;
      textarea.style.width = `${rect.width}px`;
      textarea.style.height = `${rect.height}px`;
      textarea.style.lineHeight = `${rect.height}px`;
    },
    setFont(fontFamily: string, fontSize: number) {
      textarea.style.fontFamily = fontFamily;
      textarea.style.fontSize = `${fontSize}px`;
    },
    dispose() {
      textarea.removeEventListener("keydown", onKeyDown);
      textarea.removeEventListener("keyup", onKeyUp);
      textarea.removeEventListener("paste", onPaste);
      textarea.removeEventListener("compositionstart", onCompositionStart);
      textarea.removeEventListener("compositionupdate", onCompositionUpdate);
      textarea.removeEventListener("compositionend", onCompositionEnd);
      textarea.removeEventListener("input", onInput);
      scrollGuard.unlock();
      textarea.remove();
    },
  };
  return backend;
};

/** Single-character key without Ctrl / Alt / Meta; its text comes from the browser's default insertion. */
function isPlainPrintable(event: KeyboardEvent): boolean {
  if (event.ctrlKey || event.altKey || event.metaKey) return false;
  const { key } = event;
  return key.length === 1 || (key.length === 2 && (key.codePointAt(0) ?? 0) > 0xffff);
}

function clamp(value: number, max: number) {
  return Math.max(0, Math.min(max, value));
}
