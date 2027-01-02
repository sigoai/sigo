import { isShortcutId, type ShortcutId } from "./desktop-defaults.ts";
import {
  desktopLayoutCharacter,
  macosMetaAltLetter,
  periodShortcutCharacter,
} from "./key-character.ts";
import type { TerminalFocusKey } from "./terminal-focus.ts";

type WebKey = TerminalFocusKey & { readonly code: string };

export function webClipboardChord(id: ShortcutId, apple: boolean): string | undefined {
  if (id !== "copy" && id !== "paste") return;
  const code = id === "copy" ? "KeyC" : "KeyV";
  return `${apple ? "Meta" : "Ctrl+Shift"}+${code}`;
}

export interface WebKeyboardHost {
  readonly browser: "chromium" | "firefox" | "safari" | "other";
  readonly platform: "macos" | "linux" | "windows" | "other";
}

/** iPad and iPhone use Apple keybindings while keeping device preferences in their own platform partition. */
export function isAppleKeyboard(userAgent: string): boolean {
  return /Mac|iPhone|iPad/.test(userAgent);
}

export function webKeyboardHost(userAgent: string): WebKeyboardHost {
  const platform = /Android|iPad|iPhone/.test(userAgent)
    ? "other"
    : /Windows/.test(userAgent)
      ? "windows"
      : /Macintosh/.test(userAgent)
        ? "macos"
        : /Linux/.test(userAgent)
          ? "linux"
          : "other";
  const browser = /Firefox\//.test(userAgent)
    ? "firefox"
    : /(?:Chrome|Chromium)\//.test(userAgent)
      ? "chromium"
      : /Safari\//.test(userAgent)
        ? "safari"
        : "other";
  return { browser, platform };
}

const webChords: Readonly<Partial<Record<ShortcutId, readonly [mac: string, other: string]>>> = {
  // Browsers keep Command+T, Command+W, Command+digit and their Ctrl forms for their own tabs, and
  // Option+Command+W closes every window on macOS, so tabs and panes have keys of their own here.
  "new-tab": ["Meta+Alt+KeyT", "Ctrl+Shift+KeyH"],
  "close-pane": ["Meta+Alt+KeyX", "Ctrl+Shift+Backspace"],
  "select-tab-1": ["Meta+Alt+Digit1", "Ctrl+Shift+Digit1"],
  "select-tab-2": ["Meta+Alt+Digit2", "Ctrl+Shift+Digit2"],
  "select-tab-3": ["Meta+Alt+Digit3", "Ctrl+Shift+Digit3"],
  "select-tab-4": ["Meta+Alt+Digit4", "Ctrl+Shift+Digit4"],
  "select-tab-5": ["Meta+Alt+Digit5", "Ctrl+Shift+Digit5"],
  "select-tab-6": ["Meta+Alt+Digit6", "Ctrl+Shift+Digit6"],
  "select-tab-7": ["Meta+Alt+Digit7", "Ctrl+Shift+Digit7"],
  "select-tab-8": ["Meta+Alt+Digit8", "Ctrl+Shift+Digit8"],
  "select-last-tab": ["Meta+Alt+Digit9", "Ctrl+Shift+Digit9"],
  // Option+Command+arrow changes the browser tab or its focus.
  "focus-pane-left": ["Meta+Ctrl+ArrowLeft", "Ctrl+Shift+ArrowLeft"],
  "focus-pane-right": ["Meta+Ctrl+ArrowRight", "Ctrl+Shift+ArrowRight"],
  "focus-pane-up": ["Meta+Ctrl+ArrowUp", "Ctrl+Shift+ArrowUp"],
  "focus-pane-down": ["Meta+Ctrl+ArrowDown", "Ctrl+Shift+ArrowDown"],
  "split-right": ["Meta+KeyD", "Ctrl+Shift+KeyO"],
  "split-down": ["Meta+Shift+KeyD", "Ctrl+Shift+KeyE"],
  "toggle-pane-zoom": ["Meta+Shift+Enter", "Ctrl+Shift+Enter"],
  "toggle-right-panel": ["Meta+Alt+KeyB", "Ctrl+Alt+KeyB"],
  "toggle-files": ["Meta+Shift+KeyE", ""],
  "toggle-scratch": ["Meta+KeyJ", "Ctrl+`"],
  "open-scratch-as-pane": ["Meta+Enter", ""],
  "next-attention": ["", ""],
  "open-ready-explainer": ["Meta+Shift+KeyX", "Ctrl+Shift+KeyX"],
  "terminal-search": ["Meta+KeyF", "Ctrl+Shift+KeyF"],
  "find-in-view": ["Meta+KeyF", "Ctrl+KeyF"],
  "copy-terminal-id": ["Meta+.", "Ctrl+Shift+."],
  // Browsers keep Command+Shift+T for their own closed tabs, so macOS gets no Web default.
  "reopen-closed": ["", "Ctrl+Shift+KeyZ"],
  // Root search (ADR-0065). Firefox keeps Ctrl+Shift+K for its Web Console, so it gets no default there.
  "command-palette": ["Meta+KeyK", "Ctrl+Shift+KeyK"],
};

const webDefaultIds = Object.keys(webChords).filter(isShortcutId);

/** The same place on every layout: the digit row, which Option and Shift turn into symbols, and keys without a character. */
const POSITION_KEY = /^(?:Digit[1-9]|Arrow(?:Left|Right|Up|Down)|Backspace)$/;

// These macOS browsers use Command+Period to stop loading the page.
function reservesMacPeriod(browser: WebKeyboardHost["browser"] | undefined): boolean {
  return browser === "chromium" || browser === "firefox" || browser === "safari";
}

export function webShortcutChord(
  id: ShortcutId,
  apple: boolean,
  browser?: WebKeyboardHost["browser"],
): string | undefined {
  if (id === "command-palette" && !apple && browser === "firefox") return undefined;
  if (id === "copy-terminal-id" && apple && reservesMacPeriod(browser)) return undefined;
  // Firefox opens its history with this key.
  if (id === "new-tab" && !apple && browser === "firefox") return undefined;
  return webChords[id]?.[apple ? 0 : 1] || undefined;
}

/** The Web default Command for a press; `browser` drops defaults that browser keeps (Firefox's Ctrl+Shift+K). */
export function matchWebShortcut(
  event: WebKey,
  apple: boolean,
  mapped?: string,
  browser?: WebKeyboardHost["browser"],
): ShortcutId | undefined {
  if (
    event.ctrlKey &&
    !event.altKey &&
    !event.metaKey &&
    !event.shiftKey &&
    (event.key === "`" || event.code === "Backquote") &&
    (mapped === undefined || mapped === "`")
  )
    return apple ? undefined : "toggle-scratch";
  if (POSITION_KEY.test(event.code)) {
    const chord = [
      ...(event.metaKey ? ["Meta"] : []),
      ...(event.ctrlKey ? ["Ctrl"] : []),
      ...(event.altKey ? ["Alt"] : []),
      ...(event.shiftKey ? ["Shift"] : []),
      event.code,
    ].join("+");
    return webDefaultIds.find((id) => webShortcutChord(id, apple, browser) === chord);
  }
  if (event.metaKey !== apple || event.ctrlKey === apple) return undefined;
  if (
    !event.altKey &&
    event.shiftKey !== apple &&
    periodShortcutCharacter(event, mapped) === "." &&
    webShortcutChord("copy-terminal-id", apple, browser)
  )
    return "copy-terminal-id";
  if (event.key === "Enter") {
    if (event.altKey) return undefined;
    if (event.shiftKey) return "toggle-pane-zoom";
    return apple ? "open-scratch-as-pane" : undefined;
  }
  const delivered = desktopLayoutCharacter(event.key);
  if (!delivered) return undefined;
  let character: string | undefined;
  if (apple && event.altKey) {
    if (mapped !== undefined) {
      character = macosMetaAltLetter(mapped, event);
    } else if (/^[a-z]$/.test(delivered)) {
      character = delivered;
    } else if (
      !event.shiftKey &&
      /^Key[A-Z]$/.test(event.code) &&
      (!/^\p{Letter}$/u.test(delivered) || /^\p{Script=Latin}$/u.test(delivered))
    ) {
      // macOS Meta+Alt letter presses deliver an Option-modified glyph (such as "∫" for KeyB) on Safari/Firefox where getLayoutMap is unavailable.
      character = event.code.slice(3).toLowerCase();
    }
  } else {
    if (!/^[a-z]$/.test(delivered)) return undefined;
    if (mapped !== undefined && desktopLayoutCharacter(mapped) !== delivered) return undefined;
    character = delivered;
  }
  if (!character) return undefined;
  const chord = [
    apple ? "Meta" : "Ctrl",
    ...(event.altKey ? ["Alt"] : []),
    ...(event.shiftKey ? ["Shift"] : []),
    `Key${character.toUpperCase()}`,
  ].join("+");
  return webDefaultIds.find((id) => webShortcutChord(id, apple, browser) === chord);
}

/** When the browser receives these chords, the page neither intercepts them nor forwards them to the PTY. */
export function isWebHostKey(event: WebKey, apple: boolean, host?: WebKeyboardHost): boolean {
  const { key, code, ctrlKey, altKey, metaKey, shiftKey } = event;
  const browser = host?.browser;
  const pc = host?.platform === "windows" || host?.platform === "linux";
  if (ctrlKey && !altKey && !metaKey) {
    if (key === "Tab") return true;
    if (
      ["PageUp", "PageDown"].includes(key) &&
      (!apple || (browser === "firefox" && !shiftKey) || (browser === "chromium" && shiftKey))
    )
      return true;
    if (!shiftKey) {
      if (browser === "chromium" && key === "F5" && (pc || host?.platform === "macos")) return true;
      if (pc && (browser === "chromium" || browser === "firefox") && key === "F4") return true;
      if (browser === "chromium" && pc && code === "KeyE") return true;
      if (
        browser === "firefox" &&
        ((host?.platform === "windows" && code === "KeyE") ||
          (host?.platform === "linux" && code === "KeyJ"))
      )
        return true;
    }
  }
  if (!ctrlKey && !altKey && !metaKey && !shiftKey && ["F11", "F12"].includes(key)) return true;
  if (
    key === "F6" &&
    !ctrlKey &&
    !altKey &&
    !metaKey &&
    !shiftKey &&
    (browser === "firefox" || (browser === "chromium" && pc))
  )
    return true;
  if (!apple && altKey && !ctrlKey && !metaKey && !shiftKey) {
    if (["F4", "ArrowLeft", "ArrowRight"].includes(key)) return true;
    if (pc && (browser === "chromium" || browser === "firefox") && code === "KeyD") return true;
    if (browser === "firefox" && host?.platform === "linux" && /^Digit[1-9]$/.test(code))
      return true;
  }
  if (apple ? !metaKey || ctrlKey : !ctrlKey || metaKey) return false;
  if (apple && altKey) {
    if (shiftKey) return false;
    if (["KeyI", "KeyJ", "KeyC"].includes(code)) return true;
    if (browser === "firefox" && ["ArrowUp", "ArrowDown"].includes(code)) return true;
    return (
      (browser === "firefox" || browser === "chromium") &&
      ["ArrowLeft", "ArrowRight", "KeyF"].includes(code)
    );
  }
  if (altKey) return false;
  if (
    !shiftKey &&
    (/^Digit[0-9]$/.test(code) ||
      key === "0" ||
      key === "Numpad0" ||
      (!apple && code === "KeyK") ||
      code === "KeyL")
  )
    return true;
  if (apple && !shiftKey && key === "." && reservesMacPeriod(browser)) return true;
  if (browser === "safari" && apple && (shiftKey ? code === "Backslash" : code === "Backquote"))
    return true;
  if (!apple && shiftKey && ["KeyI", "KeyJ", "KeyC"].includes(code)) return true;
  if (!apple && shiftKey && code === "KeyK" && browser === "firefox") return true;
  return (
    /^(?:(?:Numpad)?(?:Add|Subtract|Equal|Minus)|Key[NPTW]|Bracket(?:Left|Right))$/.test(code) ||
    key === "+" ||
    key === "-" ||
    key === "="
  );
}
