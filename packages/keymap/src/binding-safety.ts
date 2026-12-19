import type {
  Binding,
  BindingIssue,
  ShortcutBindingEnvironment,
  ShortcutImportContext,
} from "./binding-resolution.ts";
import type { ShortcutOverride } from "./binding-schema.ts";
// Host reservations, protected input, and unsafe override checks for shortcut bindings.
import {
  isHardProtectedShortcut,
  matchesShortcutTrigger,
  projectedShortcutPress,
  shortcutTriggersOverlap,
  triggerFromDefault,
  type ShortcutPress,
} from "./binding-trigger.ts";
import { desktopPageZoomAction } from "./desktop-defaults.ts";
import {
  DESKTOP_TERMINAL_EXIT,
  matchesTerminalExit,
  WEB_TERMINAL_EXIT_CANDIDATES,
  type DesktopTerminalExit,
} from "./terminal-focus.ts";
import { isWebHostKey } from "./web-shortcuts.ts";

export function reservedByHost(
  press: ShortcutPress,
  environment: ShortcutBindingEnvironment,
): boolean {
  const { host, platform, browser = "other", apple = platform === "macos" } = environment;
  const key = press.key.toLowerCase();
  if (
    press.key === "PrintScreen" ||
    (press.key === "Tab" && (press.altKey || press.metaKey)) ||
    (apple && press.metaKey && (press.key === " " || press.key === "Space")) ||
    (!press.altKey && !press.shiftKey && key === "v" && (apple ? press.metaKey : press.ctrlKey))
  )
    return true;
  if (host === "web") {
    return (
      WEB_TERMINAL_EXIT_CANDIDATES.some((exit) => matchesTerminalExit(press, exit)) ||
      isWebHostKey(press, apple, { platform, browser }) ||
      (!press.altKey && key === "v" && (apple ? press.metaKey : press.ctrlKey)) ||
      (apple &&
        press.metaKey &&
        !press.ctrlKey &&
        !press.altKey &&
        !press.shiftKey &&
        key === "c") ||
      (press.shiftKey &&
        !press.altKey &&
        (press.metaKey || press.ctrlKey) &&
        /^p$/i.test(press.key))
    );
  }
  const macDesktopReserved =
    platform === "macos" &&
    press.metaKey &&
    ((!press.ctrlKey && /^[hqcv]$/i.test(press.key)) ||
      (!press.ctrlKey && !press.altKey && !press.shiftKey && key === "m") ||
      (press.ctrlKey && !press.altKey && !press.shiftKey && key === "f"));
  return (
    ((environment.terminalExit ?? DESKTOP_TERMINAL_EXIT) === DESKTOP_TERMINAL_EXIT &&
      matchesTerminalExit(press, DESKTOP_TERMINAL_EXIT)) ||
    macDesktopReserved ||
    (platform !== "macos" && press.altKey && press.key === "F4")
  );
}

function overlapsTerminalExit(
  trigger: Binding["trigger"],
  exit: DesktopTerminalExit,
  environment: ShortcutBindingEnvironment,
): boolean {
  const chord = triggerFromDefault(
    exit === DESKTOP_TERMINAL_EXIT ? "Shift+Escape" : `Ctrl+Shift+${exit}`,
  );
  return (
    matchesTerminalExit(projectedShortcutPress(trigger, environment.layout), exit) ||
    (chord !== undefined && shortcutTriggersOverlap(trigger, chord, environment.layout))
  );
}

function protectedProgramInput(press: ShortcutPress, apple: boolean): boolean {
  return (
    !press.metaKey &&
    ((!press.ctrlKey && !press.altKey) ||
      (!press.shiftKey && press.ctrlKey && /^\p{Letter}$/u.test(press.key)) ||
      (press.altKey && (apple ? /^\P{C}$/u.test(press.key) : /^\p{Letter}$/u.test(press.key))))
  );
}

export function unsafeOverride(
  press: ShortcutPress,
  binding: Binding,
  environment: ShortcutBindingEnvironment,
  observed?: ShortcutPress,
  importing = false,
): BindingIssue | undefined {
  if (reservedByHost(press, environment)) return "host-reserved";
  if (
    environment.host === "desktop" &&
    binding.scope === "terminal" &&
    environment.terminalExit &&
    overlapsTerminalExit(binding.trigger, environment.terminalExit, environment)
  )
    return "terminal-exit-reserved";
  if (importing && possiblePhysicalPageZoom(binding, press, environment))
    return "host-reservation-unknown";
  const appleDesktop = environment.platform === "macos";
  if (
    environment.host === "desktop" &&
    binding.scope === "workbench" &&
    (desktopPageZoomAction(press, appleDesktop) ||
      (observed &&
        !isHardProtectedShortcut(observed) &&
        matchesShortcutTrigger(binding.trigger, observed) &&
        desktopPageZoomAction(observed, appleDesktop)))
  )
    return "host-reserved";
  if (
    isHardProtectedShortcut(press) ||
    (!press.metaKey && !press.ctrlKey && !press.altKey && ["Tab", "Escape"].includes(press.key)) ||
    /^(?:Alt|Control|Shift|Meta)(?:Left|Right)?$/.test(press.code)
  )
    return "protected-input";
  if (
    binding.scope === "terminal" &&
    !binding.allowProgramInput &&
    protectedProgramInput(press, environment.apple ?? environment.platform === "macos")
  )
    return "confirm-program-input";
}

function possiblePhysicalPageZoom(
  binding: Binding,
  press: ShortcutPress,
  environment: ShortcutBindingEnvironment,
) {
  if (
    environment.host !== "desktop" ||
    binding.scope !== "workbench" ||
    binding.trigger.kind !== "physical" ||
    !desktopPageZoomAction({ ...press, key: "+" }, environment.platform === "macos")
  )
    return false;
  const { code } = binding.trigger;
  const mapped = environment.layout?.get(code);
  // The base-key map lacks Shift characters; the same symbol position may deliver '+' on the current layout.
  const symbolPosition =
    /^(?:Backquote|Backslash|Bracket(?:Left|Right)|Comma|Digit[0-9]|Equal|Minus|Period|Quote|Semicolon|Slash|Intl(?:Backslash|Ro|Yen)|NumpadAdd)$/.test(
      code,
    );
  return (
    (press.shiftKey && (symbolPosition || mapped === "=" || mapped === "+")) ||
    (mapped === undefined && /^(?:Equal|Minus|Digit0|Numpad(?:Add|Subtract|Equal|0))$/.test(code))
  );
}

export function reservedTerminalPass(
  entry: ShortcutOverride,
  environment: ShortcutBindingEnvironment,
  source: ShortcutImportContext | undefined,
): BindingIssue | undefined {
  if (entry.kind !== "terminal") return;
  const exit =
    environment.host === "desktop"
      ? (environment.terminalExit ?? DESKTOP_TERMINAL_EXIT)
      : source?.terminalExit;
  if (exit && entry.triggers.some((trigger) => overlapsTerminalExit(trigger, exit, environment)))
    return "terminal-exit-reserved";
  if (
    source &&
    entry.triggers.some((trigger) =>
      reservedByHost(projectedShortcutPress(trigger, environment.layout), environment),
    )
  )
    return "host-reserved";
}
