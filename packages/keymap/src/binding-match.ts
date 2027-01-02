import type {
  Binding,
  ShortcutBindingEnvironment,
  ShortcutObservation,
} from "./binding-resolution.ts";
// Binding-to-observed-key matching, including layout-dependent default inference.
import {
  isHardProtectedShortcut,
  matchesShortcutTrigger,
  type ShortcutPress,
} from "./binding-trigger.ts";
import {
  isTerminalEditShortcut,
  isTerminalFontShortcut,
  type ShortcutId,
} from "./desktop-defaults.ts";
import {
  desktopFontCharacter,
  macosMetaAltLetter,
  macosShiftBracket,
  periodShortcutCharacter,
  windowsTabCharacter,
} from "./key-character.ts";
import { matchWebShortcut, webShortcutChord } from "./web-shortcuts.ts";

function windowsTabDigit(binding: Binding, environment: ShortcutBindingEnvironment) {
  if (
    environment.host === "desktop" &&
    environment.platform === "windows" &&
    binding.origin === "default" &&
    binding.trigger.kind === "character" &&
    (binding.action === "select-last-tab" || /^select-tab-[1-8]$/.test(binding.action))
  )
    return binding.trigger.key;
}

function fontUsesLayout(binding: Binding, environment: ShortcutBindingEnvironment): boolean {
  return (
    environment.host === "desktop" &&
    binding.origin === "default" &&
    binding.trigger.kind === "character" &&
    isTerminalFontShortcut(binding.action)
  );
}

function macosTabBracket(
  binding: Binding,
  environment: ShortcutBindingEnvironment,
  press: ShortcutPress,
) {
  if (
    environment.host === "desktop" &&
    environment.platform === "macos" &&
    binding.origin === "default" &&
    (binding.action === "previous-tab" || binding.action === "next-tab")
  )
    return macosShiftBracket(environment.layout?.get(press.code), press);
}

function macosDefaultMetaAltLetter(
  binding: Binding,
  environment: ShortcutBindingEnvironment,
  press: ShortcutPress,
) {
  if (
    environment.host === "desktop" &&
    environment.platform === "macos" &&
    binding.origin === "default" &&
    binding.trigger.kind === "character" &&
    binding.trigger.modifiers.includes("Meta") &&
    binding.trigger.modifiers.includes("Alt")
  )
    return macosMetaAltLetter(environment.layout?.get(press.code), press);
}

export function inferredDefault(
  binding: Binding,
  environment: ShortcutBindingEnvironment,
  press: ShortcutPress,
): boolean {
  return (
    binding.trigger.kind === "character" &&
    press.key !== binding.trigger.key &&
    (Boolean(windowsTabDigit(binding, environment)) ||
      fontUsesLayout(binding, environment) ||
      macosTabBracket(binding, environment, press) === binding.trigger.key ||
      macosDefaultMetaAltLetter(binding, environment, press) === binding.trigger.key ||
      (binding.origin === "default" &&
        binding.action === "copy-terminal-id" &&
        periodShortcutCharacter(press, environment.layout?.get(press.code)) ===
          binding.trigger.key))
  );
}

export function observedDefaultOverlap(
  first: Binding,
  second: Binding,
  environment: ShortcutBindingEnvironment,
  observation: ShortcutObservation | undefined,
): boolean {
  if (
    !observation ||
    observation.action !== second.action ||
    observation.layout !== environment.layout
  )
    return false;
  const { press } = observation;
  return (
    !isHardProtectedShortcut(press) &&
    inferredDefault(first, environment, press) &&
    matchesShortcutTrigger(second.trigger, press) &&
    matchesBinding(first, environment, press)
  );
}

export function possibleImportedDefaultOverlap(
  first: Binding,
  second: Binding,
  environment: ShortcutBindingEnvironment,
): boolean {
  const { trigger } = second;
  if (
    trigger.kind !== "character" ||
    first.trigger.modifiers.length !== trigger.modifiers.length ||
    !first.trigger.modifiers.every((modifier) => trigger.modifiers.includes(modifier))
  )
    return false;
  if (fontUsesLayout(first, environment) && first.trigger.kind === "character") {
    const key = first.trigger.key;
    const bases = environment.layout?.size ? environment.layout.values() : [key];
    return Array.from(bases).some(
      (base) =>
        desktopFontCharacter(trigger.key, base, trigger.modifiers.includes("Shift")) === key,
    );
  }
  const digit = windowsTabDigit(first, environment);
  if (!digit) return false;
  const mapped = environment.layout?.get(`Digit${digit}`) ?? digit;
  return windowsTabCharacter(trigger.key, mapped) === digit;
}

/** The Web table names one action for a key. Another action with the same key has it too, as the two finds on a Mac. */
function hasWebKeyOf(
  matched: ShortcutId | undefined,
  action: ShortcutId,
  apple: boolean,
  browser: ShortcutBindingEnvironment["browser"],
): boolean {
  if (!matched || matched === action) return matched === action;
  const chord = webShortcutChord(action, apple, browser);
  return Boolean(chord) && chord === webShortcutChord(matched, apple, browser);
}

export function matchesBinding(
  binding: Binding,
  environment: ShortcutBindingEnvironment,
  press: ShortcutPress,
): boolean {
  const { apple = environment.platform === "macos" } = environment;
  if (
    environment.host === "web" &&
    binding.origin === "default" &&
    !isTerminalEditShortcut(binding.action)
  )
    return hasWebKeyOf(
      matchWebShortcut(press, apple, environment.layout?.get(press.code), environment.browser),
      binding.action,
      apple,
      environment.browser,
    );
  const desktopDefault = environment.host === "desktop" && binding.origin === "default";
  const { trigger } = binding;
  if (desktopDefault && trigger.kind === "physical" && trigger.code.startsWith("Numpad")) {
    const name = trigger.code.slice(6);
    const key = name === "Add" ? "+" : name === "Subtract" ? "-" : name;
    if (press.key !== key) return false;
  }
  const mapped = environment.layout?.get(press.code);
  if (desktopDefault && binding.action === "copy-terminal-id")
    return matchesShortcutTrigger(trigger, press, periodShortcutCharacter(press, mapped) ?? "");
  const character = windowsTabDigit(binding, environment)
    ? windowsTabCharacter(press.key, mapped)
    : fontUsesLayout(binding, environment)
      ? desktopFontCharacter(press.key, mapped, press.shiftKey)
      : (macosTabBracket(binding, environment, press) ??
        macosDefaultMetaAltLetter(binding, environment, press) ??
        press.character);
  return matchesShortcutTrigger(trigger, press, desktopDefault ? (character ?? "") : press.key);
}
