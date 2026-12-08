// Input layer wiring (ADR-0013, SIGO-151 / SIGO-186 / SIGO-193): key press, release, paste, IME composition, and focus reporting flow through the single
// hidden input box; the view reports only what was pressed (semantic events), while the host encodes bytes.
import type { Preedit, CreateInputBackend, InputBackend } from "./input/backend.ts";
import {
  isNativeOptionText,
  isStandaloneModifier,
  isTerminalTextChord,
  keyEventOf,
  shortcutMods,
  terminalKeyMods,
} from "./input/keyboard.ts";
import type { CellMetrics } from "./pointer/paint.ts";
import type {
  TerminalInput,
  TerminalKeyEvent,
  TerminalOptionKey,
  TerminalPasteBlock,
  TerminalPasteFailure,
  TerminalPasteMode,
  TerminalViewOptions,
} from "./view-api.ts";

const PASTE_END = "\x1b[201~";

function optionSide(event: KeyboardEvent): "left" | "right" | undefined {
  if (event.key !== "Alt") return;
  if (event.code === "AltLeft") return "left";
  if (event.code === "AltRight") return "right";
}

function canEditLine(event: KeyboardEvent, side: ReturnType<typeof optionSide>): boolean {
  return (
    event.cancelable &&
    !side &&
    !event.isComposing &&
    event.keyCode !== 229 &&
    !event.getModifierState("AltGraph") &&
    !isTerminalTextChord(event)
  );
}

export interface InputHost {
  /** Host key pre-check: returning false lets the view ignore this key event so it bubbles normally to the host. */
  readonly shouldHandleKey: ((event: KeyboardEvent) => boolean) | undefined;
  readonly allowHostKey: ((event: KeyboardEvent) => boolean) | undefined;
  readonly legacyEdit: TerminalViewOptions["legacyEdit"];
  readonly optionMode: TerminalViewOptions["optionMode"];
  readonly optionKey: TerminalViewOptions["optionKey"];
  readonly optionSideObserved: TerminalViewOptions["optionSideObserved"];
  legacyEditingAvailable(): boolean;
  /** Whether bracketed paste is enabled on the terminal. */
  bracketedPaste(): boolean;
  reportsAllKeys(): boolean;
  /** Whether scrolled back into history (must return to bottom before composition starts). */
  scrolledBack(): boolean;
  /** Stop scroll easing and return to bottom. */
  returnToBottom(): void;
  /** Reposition the input box at the cursor cell. */
  placeCaret(): void;
  /** Interaction overlay needs re-push (preedit appeared, changed, or cleared). */
  overlayChanged(): void;
  emitInput(input: TerminalInput): void;
  rejectPaste(reason: TerminalPasteFailure): void;
  /** Terminal gained / lost focus (used for DEC 1004 reporting). */
  emitFocus(focused: boolean): void;
  /** Input box focus changed (solid vs hollow cursor). */
  focusChanged(focused: boolean): void;
}

function repeatOf(
  press: TerminalKeyEvent,
  current: TerminalKeyEvent | null,
  mods: number,
): TerminalKeyEvent {
  const { code, unshifted } = press;
  const text = current ? current.text : press.text;
  return {
    action: "repeat",
    code,
    mods,
    ...(text !== undefined && { text }),
    ...(unshifted !== undefined && { unshifted }),
  };
}

interface PressedKey {
  readonly key: TerminalKeyEvent;
  readonly textChord: boolean;
  readonly optionKey: TerminalOptionKey | undefined;
  readonly chordMods: number;
  latestMods: number;
}

export class ViewInput {
  readonly #host: InputHost;
  readonly #backend: InputBackend;
  /** Keys whose press was emitted (keyed by physical code) so a matching release can be emitted on keyup. */
  readonly #pressed = new Map<string, PressedKey>();
  readonly #optionPressed = new Map<"left" | "right", boolean>();
  #optionBaselineKnown = false;
  /** Preedit string during composition; null when not composing. */
  #preedit: Preedit | null = null;
  #focused = false;
  /** Last reported "terminal gained focus" state (input box focused and window in foreground). */
  #reportedFocus = false;
  #enabled = true;
  #visible = true;

  get #active(): boolean {
    return this.#enabled && this.#visible;
  }

  constructor(
    host: InputHost,
    parent: HTMLElement,
    label: string,
    createInput: CreateInputBackend,
  ) {
    this.#host = host;
    this.#backend = createInput({
      parent,
      label,
      sink: {
        key: (event) => this.#handleKey(event),
        keyUp: (event) => this.#handleKeyUp(event),
        paste: (text) => {
          this.paste(text);
        },
        compositionStart: () => this.#compositionStart(),
        compositionUpdate: (preedit) => this.#compositionUpdate(preedit),
        compositionEnd: () => this.#compositionEnd(),
        text: (data) => {
          if (this.#active) host.emitInput({ kind: "text", data });
        },
      },
    });
    this.#backend.element.addEventListener("focus", this.#onFocusChange);
    this.#backend.element.addEventListener("blur", this.#onFocusChange);
    this.#backend.element.addEventListener("focus", this.#onFocusReport);
    this.#backend.element.addEventListener("blur", this.#onFocusReport);
    parent.ownerDocument.defaultView?.addEventListener("blur", this.#onWindowBlur);
  }

  get element(): HTMLElement {
    return this.#backend.element;
  }

  get focused(): boolean {
    return this.#focused;
  }

  get preedit(): Preedit | null {
    return this.#preedit;
  }

  get pasteBlocked(): TerminalPasteBlock | undefined {
    if (!this.#active) return "inactive";
    if (this.isComposing()) return "composing";
    return undefined;
  }

  get pasteMode(): TerminalPasteMode {
    return this.#host.bracketedPaste() ? "bracketed" : "plain";
  }

  /** Submit text as a user paste, wrapping in bracketed paste based on terminal mode. */
  paste(text: string): "submitted" | TerminalPasteFailure {
    const mode = this.pasteMode;
    const blocked = this.pasteBlocked;
    if (blocked || !text) {
      const reason = blocked ?? "empty";
      this.#host.rejectPaste(reason);
      return reason;
    }
    let data = text;
    if (mode === "bracketed") {
      // Removing an end marker can rejoin surrounding text into another marker; reject if a complete marker remains after two passes to avoid repeated scanning.
      const cleaned = text.replaceAll(PASTE_END, "").replaceAll(PASTE_END, "");
      if (cleaned.includes(PASTE_END)) {
        this.#host.rejectPaste("unsafe-paste");
        return "unsafe-paste";
      }
      data = `\x1b[200~${cleaned}${PASTE_END}`;
    }
    this.#host.emitInput({ kind: "paste", data, pasteMode: mode });
    return "submitted";
  }

  focus(): void {
    if (this.#active) this.#backend.focus();
  }

  setEnabled(enabled: boolean): void {
    if (this.#enabled === enabled) return;
    this.#enabled = enabled;
    this.#syncAvailability();
  }

  setVisible(visible: boolean): void {
    if (this.#visible === visible) return;
    this.#visible = visible;
    this.#syncAvailability();
  }

  #syncAvailability(): void {
    const active = this.#active;
    if (!active) {
      this.#releasePressed();
      this.cancelComposition();
      this.blur();
    }
    this.#backend.element.inert = !active;
    if (active) this.#backend.element.removeAttribute("aria-hidden");
    else this.#backend.element.setAttribute("aria-hidden", "true");
  }

  blur(): void {
    this.#backend.blur();
  }

  hasFocus(): boolean {
    return this.#backend.hasFocus();
  }

  isComposing(): boolean {
    return this.#backend.isComposing();
  }

  resetKeyOwnership(): void {
    this.#pressed.clear();
    this.#optionPressed.clear();
    this.#optionBaselineKnown = false;
  }

  cancelComposition(): void {
    this.#backend.cancelComposition?.();
  }

  wheelArrow(code: "ArrowUp" | "ArrowDown"): void {
    if (!this.#visible) return;
    const base = { code, mods: 0 };
    if (this.#pressed.has(code)) {
      // When the physical arrow key is already owned by the program, wheel only repeats; physical keyup still owns release.
      this.#host.emitInput({ kind: "wheel", data: "", key: { ...base, action: "repeat" } });
      return;
    }
    this.#host.emitInput({ kind: "wheel", data: "", key: { ...base, action: "press" } });
    this.#host.emitInput({ kind: "wheel", data: "", key: { ...base, action: "release" } });
  }

  setFont(fontFamily: string, fontSize: number): void {
    this.#backend.setFont(fontFamily, fontSize);
  }

  /**
   * Keep input box aligned with the real cursor (even when cursor is hidden by the program); renderer draws preedit at cursor cell (overlay).
   * Step aside when the pointer layer positions the input box for a context menu.
   */
  followCursor(
    cursor: { readonly x: number; readonly y: number },
    cell: CellMetrics,
    offset: number,
    fraction: number,
    held: boolean,
  ): void {
    if (held) return;
    const { width, height } = cell;
    this.#backend.placeCaret({
      left: cursor.x * width,
      top: (cursor.y + offset + fraction) * height,
      width,
      height,
    });
  }

  dispose(): void {
    this.#releasePressed();
    this.#backend.element.ownerDocument.defaultView?.removeEventListener(
      "blur",
      this.#onWindowBlur,
    );
    this.#backend.element.removeEventListener("focus", this.#onFocusChange);
    this.#backend.element.removeEventListener("blur", this.#onFocusChange);
    this.#backend.element.removeEventListener("focus", this.#onFocusReport);
    this.#backend.element.removeEventListener("blur", this.#onFocusReport);
    this.#backend.dispose();
  }

  /** After an async clipboard read completes, deliver the original key as a complete press and release to the host. */
  tapKey(event: KeyboardEvent): boolean {
    if (!this.#active || !this.hasFocus() || this.isComposing()) return false;
    const key = keyEventOf(event, "press", true, false);
    if (!key) return false;
    this.#host.emitInput({ kind: "key", data: "", key, at: event.timeStamp });
    this.#emitRelease(key, key.mods);
    return true;
  }

  /** Key press (SIGO-186): reports only what was pressed (`data` is the text produced for hints), while the host encodes bytes. */
  #handleKey(event: KeyboardEvent): boolean {
    if (!this.#active) return false;
    const side = optionSide(event);
    this.#observeOptionBaseline(event);
    if (!event.repeat && side && event.altKey) this.#optionPressed.set(side, event.isTrusted);
    const owned = this.#pressed.get(event.code);
    if (event.repeat ? !owned : this.#host.shouldHandleKey?.(event) === false) return false;
    if (!event.repeat && isStandaloneModifier(event.code) && !this.#host.reportsAllKeys())
      return false;
    const traditional = this.#host.legacyEditingAvailable();
    const optionKey = event.repeat ? owned?.optionKey : this.#resolveOptionKey(event);
    const nativeOptionText =
      (event.repeat ? owned?.textChord === true : traditional && !optionKey) &&
      isNativeOptionText(event);
    const textChord = isTerminalTextChord(event) || nativeOptionText;
    const allowHostKey = event.repeat || this.#host.allowHostKey?.(event) === true;
    const current = keyEventOf(
      event,
      event.repeat ? "repeat" : "press",
      allowHostKey,
      textChord,
      optionKey,
    );
    const key =
      event.repeat && owned
        ? repeatOf(owned.key, current, terminalKeyMods(event, textChord))
        : current;
    if (!key) return false;
    const legacyEdit =
      traditional && canEditLine(event, side)
        ? event.repeat
          ? owned?.chordMods === shortcutMods(event)
            ? owned.key.legacyEdit
            : undefined
          : this.#host.legacyEdit?.(event)
        : undefined;
    this.#emitPress(event, legacyEdit ? { ...key, legacyEdit } : key, textChord, optionKey, owned);
    return true;
  }

  #observeOptionBaseline(event: KeyboardEvent) {
    if (event.altKey || event.getModifierState("AltGraph")) return;
    // Refocusing may still have Option held from an older view; wait until aggregate Alt is released before establishing side baseline.
    this.#optionPressed.clear();
    this.#optionBaselineKnown = true;
  }

  #resolveOptionKey(event: KeyboardEvent) {
    if (
      !event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.getModifierState("AltGraph") ||
      !navigator.platform.startsWith("Mac")
    )
      return;
    const mode = this.#host.optionMode?.();
    if (
      mode === "bothAlt" ||
      (this.#optionBaselineKnown &&
        this.#optionPressed.size === 1 &&
        ((mode === "leftAlt" && this.#optionPressed.has("left")) ||
          (mode === "rightAlt" && this.#optionPressed.has("right"))))
    )
      return this.#host.optionKey?.(event);
  }

  #emitPress(
    event: KeyboardEvent,
    key: TerminalKeyEvent,
    textChord: boolean,
    optionKey: TerminalOptionKey | undefined,
    owned: PressedKey | undefined,
  ) {
    if (key.action === "repeat" && owned) owned.latestMods = key.mods;
    else if (key.code !== "Unidentified") {
      this.#pressed.set(key.code, {
        key,
        textChord,
        optionKey,
        chordMods: shortcutMods(event),
        latestMods: key.mods,
      });
    }
    const legacyEdit = key.action === "repeat" ? owned?.key.legacyEdit : key.legacyEdit;
    const typed = !legacyEdit && (textChord || (!event.ctrlKey && !event.altKey && !event.metaKey));
    const data = typed ? (key.text ?? "") : "";
    this.#host.emitInput({ kind: "key", data, key, at: event.timeStamp });
  }

  /** Release a pressed key: emit a release event (host encodes bytes only when the program requests event types). */
  #handleKeyUp(event: KeyboardEvent) {
    const side = optionSide(event);
    if (side) {
      if (this.#optionPressed.get(side) && event.isTrusted) this.#host.optionSideObserved?.(side);
      this.#optionPressed.delete(side);
    }
    this.#observeOptionBaseline(event);
    const owned = this.#pressed.get(event.code);
    if (!owned) return;
    this.#pressed.delete(event.code);
    const textChord = owned.textChord && (isTerminalTextChord(event) || isNativeOptionText(event));
    this.#emitRelease(owned.key, terminalKeyMods(event, textChord));
  }

  #releasePressed = () => {
    // Physical keyup may never arrive after blur; close any known physical keys already emitted by this view.
    for (const { key, latestMods } of this.#pressed.values()) this.#emitRelease(key, latestMods);
    this.#pressed.clear();
    this.#optionPressed.clear();
    this.#optionBaselineKnown = false;
  };

  #emitRelease({ code, unshifted, legacyEdit }: TerminalKeyEvent, mods: number): void {
    this.#host.emitInput({
      kind: "key",
      data: "",
      key: {
        action: "release",
        code,
        mods,
        ...(unshifted !== undefined && { unshifted }),
        ...(legacyEdit !== undefined && { legacyEdit }),
      },
    });
  }

  #onWindowBlur = () => {
    this.#releasePressed();
    this.cancelComposition();
  };

  #compositionStart() {
    if (!this.#active) {
      this.cancelComposition();
      return;
    }
    // Starting composition while scrolled back: jump to bottom so candidate window and preedit track the real cursor rather than a stale viewport position.
    if (this.#host.scrolledBack()) this.#host.returnToBottom();
    this.#preedit = { text: "", selectionStart: 0, selectionEnd: 0 };
    this.#host.placeCaret();
  }

  #compositionUpdate(preedit: Preedit) {
    if (!this.#active) return;
    this.#preedit = preedit;
    this.#host.placeCaret();
    this.#host.overlayChanged();
  }

  #compositionEnd() {
    this.#preedit = null;
    this.#host.overlayChanged();
  }

  #onFocusChange = () => {
    const focused = this.#backend.hasFocus();
    if (focused === this.#focused) return;
    this.#focused = focused;
    if (!focused) {
      this.#releasePressed();
      this.#backend.cancelComposition?.();
    }
    this.#host.focusChanged(focused);
  };

  /** Focus reporting (SIGO-193): focus requires input box focus and foreground window; switching windows also triggers focus/blur on the input box. */
  #onFocusReport = () => {
    const focused = this.#backend.hasFocus() && document.hasFocus();
    if (focused === this.#reportedFocus) return;
    this.#reportedFocus = focused;
    this.#host.emitFocus(focused);
  };
}
