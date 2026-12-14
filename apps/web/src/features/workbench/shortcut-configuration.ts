import {
  DESKTOP_COMMAND_IDS,
  DESKTOP_DEFAULTS,
  DESKTOP_TERMINAL_EXIT,
  desktopShortcutBindings,
  isAppleKeyboard,
  isShortcutId,
  isTerminalEditShortcut,
  isTerminalViewShortcut,
  resolveShortcutBindings,
  TERMINAL_EDIT_SHORTCUTS,
  shortcutChordLabel,
  shortcutTriggerLabel,
  webKeyboardHost,
  webShortcutChord,
  type BindingIssue,
  type DesktopTerminalExit,
  type ShortcutBindingEnvironment,
  type ShortcutId,
  type ShortcutObservation,
  type ShortcutOverride,
} from "@sigo/keymap";

export const bindingIssueLabel: Readonly<Record<BindingIssue, string>> = {
  fixed: "Managed by the host or terminal focus rules.",
  "unsupported-scope": "This scope is not supported for this action on the current host.",
  "host-reserved": "Reserved by the system or browser. Choose another shortcut.",
  "host-reservation-unknown":
    "The current keyboard layout cannot confirm whether this physical key is used for page zoom, so it is disabled. Test it in the editor.",
  "terminal-exit-reserved": "Reserved for exiting terminal input on this host; disabled.",
  "protected-input": "Used for IME or keyboard navigation and cannot be bound.",
  "confirm-program-input":
    "Once saved, this runnable app action will intercept input normally sent to the terminal program.",
  "possible-conflict":
    "The current layout cannot confirm the shifted character; it may overlap with a default shortcut.",
  conflict: "Conflicts with another binding in an overlapping scope; disabled.",
};

const nativeDefaults = new Set<ShortcutId>(DESKTOP_COMMAND_IDS);
const webDefaults = Object.keys(DESKTOP_DEFAULTS).filter(
  (id): id is ShortcutId =>
    isShortcutId(id) && Boolean(webShortcutChord(id, true) || webShortcutChord(id, false)),
);
const webTerminalCommands = DESKTOP_COMMAND_IDS.filter(
  (id) => isTerminalViewShortcut(id) || id === "redraw-terminal" || id === "copy" || id === "paste",
);

export function createShortcutConfiguration(
  desktop: boolean,
  actions: Iterable<ShortcutId>,
  overrides: readonly ShortcutOverride[],
  layout?: ReadonlyMap<string, string>,
  confirmed: ReadonlySet<ShortcutId> = new Set(),
  terminalExit?: DesktopTerminalExit,
) {
  const { userAgent } = navigator;
  const browser = webKeyboardHost(userAgent);
  const apple = desktop ? browser.platform === "macos" : isAppleKeyboard(userAgent);
  const environment = {
    ...browser,
    // Reuse desktop shortcut platform detection; non-desktop user agents appear in tests and mobile Web.
    platform: desktop && browser.platform === "other" ? "linux" : browser.platform,
    host: desktop ? "desktop" : "web",
    apple,
    layout,
    terminalExit: desktop ? (terminalExit ?? DESKTOP_TERMINAL_EXIT) : terminalExit,
  } satisfies ShortcutBindingEnvironment;
  const supported = new Set<ShortcutId>(
    desktop ? nativeDefaults : [...webDefaults, ...webTerminalCommands],
  );
  if (environment.platform === "macos") {
    for (const id of TERMINAL_EDIT_SHORTCUTS) supported.add(id);
  }
  for (const id of actions) supported.add(id);
  const hasDefault = (id: ShortcutId) =>
    !desktop || nativeDefaults.has(id) || isTerminalEditShortcut(id);
  const resolve = (entries: readonly ShortcutOverride[], observation?: ShortcutObservation) =>
    resolveShortcutBindings(environment, supported, entries, hasDefault, observation);
  const resolveImport = (
    entries: readonly ShortcutOverride[],
    terminalExit: DesktopTerminalExit | undefined,
  ) =>
    resolveShortcutBindings(
      desktop ? { ...environment, terminalExit } : environment,
      supported,
      entries,
      hasDefault,
      undefined,
      { terminalExit },
    );
  const effective = resolve(overrides);
  const { platform } = environment;

  function labels(id: ShortcutId): readonly string[] {
    const active = effective.bindings.filter(({ action }) => action === id);
    const custom = active
      .filter(({ origin }) => origin === "user")
      .map(({ trigger }) => shortcutTriggerLabel(trigger, apple));
    if (!active.some(({ origin }) => origin === "default")) return custom;
    if (isTerminalEditShortcut(id))
      return [...desktopShortcutBindings(id, "macos", true), ...custom];
    if (desktop && platform !== "other") {
      const known = confirmed.has(id);
      const defaults = desktopShortcutBindings(id, platform, known);
      return [...(!known && custom.length > 0 ? defaults.slice(1) : defaults), ...custom];
    }
    const defaultChord = webShortcutChord(id, apple, browser.browser);
    return defaultChord
      ? [shortcutChordLabel(defaultChord, apple ? "macos" : "linux"), ...custom]
      : custom;
  }

  return { environment, overrides, effective, supported, resolve, resolveImport, labels };
}

export type ShortcutConfiguration = ReturnType<typeof createShortcutConfiguration>;

export function sameShortcutEnvironment(
  expected: ShortcutBindingEnvironment,
  current: ShortcutBindingEnvironment,
): boolean {
  if (
    expected.host !== current.host ||
    expected.platform !== current.platform ||
    expected.browser !== current.browser ||
    expected.apple !== current.apple ||
    expected.terminalExit !== current.terminalExit
  )
    return false;
  const first = expected.layout;
  const second = current.layout;
  return (
    first === second ||
    (first !== undefined &&
      second !== undefined &&
      first.size === second.size &&
      Array.from(first).every(([code, character]) => second.get(code) === character))
  );
}
