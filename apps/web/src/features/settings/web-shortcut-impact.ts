import {
  matchWebShortcut,
  shortcutChordLabel,
  webShortcutChord,
  type ShortcutBindingEnvironment,
  type ShortcutId,
  type ShortcutPress,
} from "@sigo/keymap";

type Impact = { action: ShortcutId; browserAction: string; chord: string };

/** Confirmed browser defaults for preview only; does not alter actual shortcut reservation or dispatch. */
export function isDesktopMacBrowser(
  environment: ShortcutBindingEnvironment,
  platform: string,
  maxTouchPoints: number,
): boolean {
  return environment.platform === "macos" && !(platform === "MacIntel" && maxTouchPoints > 1);
}

export function webShortcutImpacts(
  environment: ShortcutBindingEnvironment,
  desktopMac: boolean,
): Impact[] {
  if (environment.host !== "web") return [];
  const { browser, apple } = environment;
  const known = browser === "chromium" || browser === "firefox" || browser === "safari";
  const entries: Array<[ShortcutId, string]> = [];
  if (apple && desktopMac && known) {
    entries.push(
      ["terminal-search", "browser Find in page"],
      ["find-in-view", "browser Find in page"],
      ["split-right", "bookmark current page"],
    );
    entries.push([
      "split-down",
      browser === "safari" ? "add to Reading List" : "bookmark all tabs",
    ]);
    if (browser === "firefox") entries.push(["toggle-scratch", "browser Downloads"]);
    if (browser === "chromium") entries.push(["toggle-right-panel", "browser Bookmark Manager"]);
  } else if (
    !apple &&
    browser === "chromium" &&
    (environment.platform === "windows" || environment.platform === "linux")
  ) {
    entries.push(
      ["find-in-view", "browser Find in page"],
      ["split-right", "browser Bookmark Manager"],
      // Edge says that it is Chromium.
      ["split-down", "sidebar search in Edge"],
      ["command-palette", "duplicate tab in Edge"],
    );
  }
  return entries.flatMap(([action, browserAction]) => {
    const chord = webShortcutChord(action, apple ?? false, browser);
    return chord
      ? [{ action, browserAction, chord: shortcutChordLabel(chord, apple ? "macos" : "linux") }]
      : [];
  });
}

export function webShortcutImpact(
  environment: ShortcutBindingEnvironment,
  press: ShortcutPress,
  desktopMac: boolean,
): string | undefined {
  const matched = matchWebShortcut(
    press,
    environment.apple ?? false,
    environment.layout?.get(press.code),
    environment.browser,
  );
  return webShortcutImpacts(environment, desktopMac).find(({ action }) => action === matched)
    ?.browserAction;
}
