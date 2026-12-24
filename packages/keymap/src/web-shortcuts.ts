import type { ShortcutId } from "./index.ts";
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

const webChords = {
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
  "copy-terminal-id": ["Meta+.", "Ctrl+Shift+."],
  // Browsers keep Command+Shift+T for their own closed tabs, so macOS gets no Web default.
  "reopen-closed": ["", "Ctrl+Shift+KeyZ"],
  // Root search (ADR-0065). Firefox keeps Ctrl+Shift+K for its Web Console, so it gets no default there.
  "command-palette": ["Meta+KeyK", "Ctrl+Shift+KeyK"],
} as const satisfies Partial<Record<ShortcutId, readonly [string, string]>>;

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
  if (
    id === "command-palette" ||
    id === "copy-terminal-id" ||
    id === "split-right" ||
    id === "split-down" ||
    id === "toggle-pane-zoom" ||
    id === "toggle-right-panel" ||
    id === "toggle-files" ||
    id === "toggle-scratch" ||
    id === "open-scratch-as-pane" ||
    id === "next-attention" ||
    id === "open-ready-explainer" ||
    id === "terminal-search" ||
    id === "reopen-closed"
  )
    return webChords[id][apple ? 0 : 1] || undefined;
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
  return (
    [
      "split-right",
      "split-down",
      "reopen-closed",
      "toggle-right-panel",
      "toggle-files",
      "toggle-scratch",
      "next-attention",
      "open-ready-explainer",
      "terminal-search",
      "command-palette",
    ] as const
  ).find((id) => webShortcutChord(id, apple, browser) === chord);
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
