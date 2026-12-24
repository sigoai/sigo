import { matchesTerminalEntry, type TerminalOptionMode } from "@sigo/keymap";
import type { InputRules } from "@sigo/terminal-engine/bindings";
import type { InputModes, KeyPress } from "@sigo/terminal-engine/parser";

import { registerTerminalComposition } from "../keyboard/shortcuts.ts";
import { isCopyChord } from "./terminal-copy.ts";

/** The elements of one terminal in the page. The textarea is next to the scroll container. */
export interface TerminalElements {
  readonly host: HTMLElement;
  readonly input: HTMLTextAreaElement;
}

/** One thing the user typed. The Worker resolves it in order, against the program's modes. */
export type TypedInput =
  /** `edit` is a line-editing shortcut, such as `word-left`. */
  | { readonly kind: "key"; readonly press: KeyPress; readonly edit?: string | undefined }
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "paste"; readonly text: string };

/** Text an input method is composing, with its selected clause (or caret) in UTF-16 units. */
export interface Preedit {
  readonly text: string;
  readonly start: number;
  readonly length: number;
}

/** A rectangle in the page's viewport, in CSS pixels. */
export interface CaretRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

/** What the keyboard settings and the shortcut layer say about a key. */
export interface KeyPolicy {
  readonly mac: boolean;
  readonly lineEdit: (event: KeyboardEvent) => string | undefined;
  /** A Command chord the user gave to terminal programs. */
  readonly forwarded: (event: KeyboardEvent) => boolean;
  readonly optionMode: () => TerminalOptionMode;
  readonly optionSideObserved: (side: "left" | "right") => void;
  /** The key that leaves the terminal, so that the keyboard is never trapped. */
  readonly leaves: (event: KeyboardEvent) => boolean;
}

export interface TerminalInputOptions extends TerminalElements {
  readonly rules: Pick<InputRules, "physicalKey" | "routeKey" | "routeText">;
  readonly policy: KeyPolicy;
  readonly typed: (input: TypedInput) => void;
  /** Copy the selected text. */
  readonly copy: () => void;
  /** Files from the clipboard: images, or others when there is no text to paste. */
  readonly files: (files: readonly File[]) => void;
  /** The composed text changed. Empty text means that nothing is composed. */
  readonly composing: (preedit: Preedit) => void;
  readonly focused: (focused: boolean) => void;
  /** The user clicked the screen, or pressed Enter on it. */
  readonly entered: () => void;
}

const MODS = { shift: 1, control: 2, alt: 4, command: 8 } as const;
const NO_PREEDIT: Preedit = { text: "", start: 0, length: 0 };

/**
 * Reads the keyboard, the input method and the clipboard through one invisible textarea, which stays
 * at the cursor so that the input method opens its window there. The rules for keys and text are
 * Desktop's, in `sigo-terminal-input`; only the event order of browsers is handled here.
 */
export class TerminalInput {
  readonly #options: TerminalInputOptions;
  readonly #abort = new AbortController();
  readonly #optionsDown = new Set<"left" | "right">();
  #composing = false;
  /** The composition was given up; ignore it until the next one starts. */
  #canceled = false;
  /** The last key was sent as Alt, but macOS may still compose its accent. */
  #ignoreAccent = false;
  /** The focus leaves and returns only to end a composition. */
  #restarting = false;
  /**
   * A finished composition that is not typed yet. Chromium also finishes a composition when the focus
   * leaves, just before the blur event, so the commit waits for the end of the current task.
   */
  #commit: { readonly text: string; readonly timer: ReturnType<typeof setTimeout> } | undefined;
  /**
   * A key that types text. macOS input methods replace the text of a plain key without composing
   * (Chinese punctuation), so what it typed is only known in the `input` event.
   */
  #typing: KeyPress | undefined;

  constructor(options: TerminalInputOptions) {
    this.#options = options;
    const { host, input: element } = options;
    const { signal } = this.#abort;
    element.addEventListener("keydown", (event) => this.#keyDown(event), { signal });
    element.addEventListener("keyup", (event) => this.#keyUp(event), { signal });
    element.addEventListener("input", (event) => this.#inserted(event), { signal });
    element.addEventListener("compositionstart", () => this.#compositionStart(), { signal });
    element.addEventListener("compositionupdate", ({ data }) => this.#preedit(data), { signal });
    element.addEventListener("compositionend", ({ data }) => this.#compositionEnd(data), {
      signal,
    });
    element.addEventListener("paste", (event) => this.#paste(event), { signal });
    element.addEventListener("focus", () => this.#restarting || options.focused(true), { signal });
    element.addEventListener("blur", () => this.#blurred(), { signal });
    host.addEventListener("mousedown", (event) => this.#pressed(event), { signal });
    // A click, unlike a press, never comes from scrolling.
    host.addEventListener("click", () => this.#enter(), { signal });
    host.addEventListener("keydown", (event) => this.#hostKeyDown(event), { signal });
    for (const target of [host, element]) {
      const unregister = registerTerminalComposition(target, this.isComposing, this.hasFocus);
      signal.addEventListener("abort", unregister, { once: true });
    }
    if (this.hasFocus()) options.focused(true);
  }

  dispose(): void {
    this.#takeCommit();
    this.#cancelComposition();
    this.#abort.abort();
  }

  focus(): void {
    this.#options.input.focus({ preventScroll: true });
  }

  readonly hasFocus = (): boolean =>
    this.#options.input.ownerDocument.activeElement === this.#options.input;

  readonly isComposing = (): boolean => this.#composing;

  /** Pressing the screen must not take the keyboard away from the textarea. */
  #pressed(event: MouseEvent): void {
    const { host } = this.#options;
    const onScrollbar =
      event.target === host &&
      (event.offsetX >= host.clientWidth || event.offsetY >= host.clientHeight);
    if (event.button !== 0 || onScrollbar) return;
    event.preventDefault();
    this.focus();
  }

  /** The browser has nothing to copy, and could open its developer tools instead. */
  #copies(event: KeyboardEvent): boolean {
    if (!isCopyChord(event, this.#options.policy.mac)) return false;
    event.preventDefault();
    this.#options.copy();
    return true;
  }

  #hostKeyDown(event: KeyboardEvent): void {
    if (event.target !== this.#options.host || this.#copies(event)) return;
    if (!matchesTerminalEntry(event)) return;
    event.preventDefault();
    this.#enter();
  }

  #enter(): void {
    this.focus();
    this.#options.entered();
  }

  /** Puts the textarea on the cursor's cell, inside its container so that nothing scrolls to it. */
  placeCaret(caret: CaretRect): void {
    const { input: element } = this.#options;
    const container = element.offsetParent?.getBoundingClientRect();
    if (!container) return;
    Object.assign(element.style, {
      left: `${clamp(caret.left - container.left, container.width - caret.width)}px`,
      top: `${clamp(caret.top - container.top, container.height - caret.height)}px`,
      width: `${caret.width}px`,
      height: `${caret.height}px`,
      fontSize: `${caret.height}px`,
      lineHeight: `${caret.height}px`,
    });
  }

  #keyDown(event: KeyboardEvent): void {
    const { rules, policy, typed } = this.#options;
    this.#flushCommit();
    this.#typing = undefined;
    this.#ignoreAccent = false;
    const side = optionSide(event);
    if (side) this.#optionsDown.add(side);
    // The input method owns these keys, also the ones that choose, commit or cancel.
    if (this.#composing || event.isComposing || event.key === "Process") return;
    // macOS starts to compose an accent for a dead key, but Option can still be Alt there.
    const dead = event.key === "Dead";
    if (event.keyCode === 229 && !dead) return;
    if (this.#copies(event)) return;
    if (policy.leaves(event)) {
      event.preventDefault();
      this.#options.host.focus({ preventScroll: true });
      return;
    }
    const typesCharacter = this.#modifierTypesCharacter(event);
    const mods = typesCharacter ? 0 : modifiers(event);
    const press: KeyPress = {
      ...rules.physicalKey(physicalCode(event)),
      mods,
      repeat: event.repeat,
      text: "",
    };
    const edit = policy.lineEdit(event);
    const route =
      edit !== undefined || policy.forwarded(event) ? "key" : rules.routeKey(mods, false);
    if (route === "shortcut") return;
    if (!policy.mac && isBrowserPasteChord(event, mods)) return;
    if (route === "text" && dead) return;
    if (route === "text" && isCharacter(event.key)) {
      this.#typing = press;
      return;
    }
    // Modifiers alone and keys that only the browser knows send nothing.
    if (press.key === 0 || MODIFIER_KEYS.has(event.key)) return;
    event.preventDefault();
    this.#ignoreAccent = dead;
    typed({ kind: "key", press, edit });
  }

  #keyUp(event: KeyboardEvent): void {
    const side = optionSide(event);
    if (!side) return;
    if (this.#optionsDown.delete(side) && event.isTrusted)
      this.#options.policy.optionSideObserved(side);
  }

  /** AltGr, and an Option key that the settings let type characters. */
  #modifierTypesCharacter(event: KeyboardEvent): boolean {
    if ((!isCharacter(event.key) && event.key !== "Dead") || event.metaKey) return false;
    const { mac, optionMode } = this.#options.policy;
    if (!mac) return event.getModifierState("AltGraph");
    if (!event.altKey || event.ctrlKey) return false;
    const mode = optionMode();
    if (mode === "bothAlt" || mode === "native") return mode === "native";
    const altSide = mode === "leftAlt" ? "left" : "right";
    return !(this.#optionsDown.size === 1 && this.#optionsDown.has(altSide));
  }

  #inserted(event: InputEvent): void {
    this.#flushCommit();
    if (this.#composing || event.isComposing) {
      if (this.#composing) this.#preedit(event.data ?? "");
      return;
    }
    const press = this.#typing;
    this.#typing = undefined;
    const text = event.data ?? this.#options.input.value;
    this.#options.input.value = "";
    // Some browsers report a finished composition once more here.
    if (event.inputType.includes("Composition") || !event.inputType.startsWith("insert")) return;
    this.#produced(text, false, press);
  }

  /** Text from a key, a composition, dictation or the emoji picker. */
  #produced(text: string, composed: boolean, press?: KeyPress): void {
    const { rules, typed } = this.#options;
    const route = rules.routeText(text, composed, press !== undefined);
    if (route === "key" && press) typed({ kind: "key", press: { ...press, text } });
    else if (route !== "nothing") typed({ kind: "text", text });
  }

  #compositionStart(): void {
    this.#flushCommit();
    this.#composing = true;
    this.#canceled = this.#ignoreAccent;
    this.#typing = undefined;
    if (this.#ignoreAccent) setTimeout(() => this.#endAccent());
    this.#ignoreAccent = false;
  }

  /** Ends the accent of a key that was sent as Alt, so that it does not join the next letter. */
  #endAccent(): void {
    if (!this.#composing || !this.#canceled || !this.hasFocus()) return;
    this.#restarting = true;
    this.#options.input.blur();
    this.focus();
    this.#restarting = false;
  }

  #preedit(text: string): void {
    if (this.#canceled) return;
    const { input: element, composing } = this.#options;
    // The textarea is empty before a composition, so its selection counts from the composed text.
    const inPlace = element.value === text;
    const start = inPlace ? element.selectionStart : text.length;
    const end = inPlace ? element.selectionEnd : text.length;
    composing({ text, start, length: end - start });
  }

  #compositionEnd(text: string): void {
    const canceled = this.#canceled;
    this.#composing = false;
    this.#canceled = false;
    this.#options.input.value = "";
    if (canceled) return;
    this.#options.composing(NO_PREEDIT);
    this.#commit = { text, timer: setTimeout(() => this.#flushCommit()) };
  }

  /** Types the finished composition. Every later input calls this first, so the order holds. */
  #flushCommit(): void {
    const text = this.#takeCommit();
    if (text !== undefined) this.#produced(text, true);
  }

  #takeCommit(): string | undefined {
    const commit = this.#commit;
    this.#commit = undefined;
    if (commit) clearTimeout(commit.timer);
    return commit?.text;
  }

  #cancelComposition(): void {
    if (!this.#composing || this.#canceled) return;
    this.#canceled = true;
    this.#options.composing(NO_PREEDIT);
  }

  #paste(event: ClipboardEvent): void {
    this.#flushCommit();
    event.preventDefault();
    if (this.#composing) return;
    const text = event.clipboardData?.getData("text/plain");
    const files = [...(event.clipboardData?.files ?? [])];
    // As on Desktop, a picture goes before its description.
    if (files.some(({ type }) => type.startsWith("image/")) || (files.length > 0 && !text))
      this.#options.files(files);
    else if (text) this.#options.typed({ kind: "paste", text });
  }

  #blurred(): void {
    if (this.#restarting) return;
    // The browser commits what was composed, but leaving the terminal is no choice to type it.
    this.#takeCommit();
    this.#cancelComposition();
    this.#typing = undefined;
    this.#optionsDown.clear();
    this.#options.focused(false);
  }
}

function clamp(value: number, largest: number): number {
  return Math.max(0, Math.min(value, largest));
}

const MODIFIER_KEYS = new Set([
  "Shift",
  "Control",
  "Alt",
  "Meta",
  "AltGraph",
  "CapsLock",
  "NumLock",
  "Fn",
  "FnLock",
]);

/** The browser itself pastes with these outside macOS, and the text comes as an event. */
function isBrowserPasteChord(event: KeyboardEvent, mods: number): boolean {
  return (mods & ~MODS.shift) === MODS.control && event.key.toLowerCase() === "v";
}

/** A key names either itself ("ArrowUp") or the one character that it types. */
function isCharacter(key: string): boolean {
  return key !== "" && String.fromCodePoint(key.codePointAt(0) ?? 0) === key;
}

function modifiers(event: KeyboardEvent): number {
  return (
    (event.shiftKey ? MODS.shift : 0) |
    (event.ctrlKey ? MODS.control : 0) |
    (event.altKey ? MODS.alt : 0) |
    (event.metaKey ? MODS.command : 0)
  );
}

function optionSide(event: KeyboardEvent): "left" | "right" | undefined {
  if (event.key !== "Alt") return undefined;
  return event.code === "AltRight" ? "right" : "left";
}

/** The key position. Desktop has no positions for the number pad: it types characters or moves. */
function physicalCode({ code, key }: KeyboardEvent): string {
  if (!code.startsWith("Numpad") || code === "NumpadEnter") return code;
  return isCharacter(key) ? "" : key;
}

const encoder = new TextEncoder();

/** The bytes for `input`. `key` holds its key's bytes from the program's key encoder. */
export function typedBytes(
  rules: Pick<InputRules, "encodeTextPaste" | "lineEditBytes">,
  { input, key, modes }: { input: TypedInput; key: Uint8Array; modes: InputModes },
): Uint8Array {
  switch (input.kind) {
    case "key":
      return (input.edit && rules.lineEditBytes(input.edit, modes.kittyFlags)) || key;
    case "text":
      return encoder.encode(input.text);
    case "paste":
      return rules.encodeTextPaste(input.text, modes.bracketedPaste);
  }
}
