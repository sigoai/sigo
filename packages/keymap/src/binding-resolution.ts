import type {
  BindingScope,
  KeyboardPreferences,
  KeyboardPlatform,
  ShortcutOverride,
  ShortcutTrigger,
} from "./binding-schema.ts";
import {
  isHardProtectedShortcut,
  matchesShortcutTrigger,
  projectedShortcutPress,
  shortcutTriggersOverlap,
  triggerFromDefault,
  type ShortcutPress,
} from "./binding-trigger.ts";
import {
  DESKTOP_DEFAULTS,
  desktopDefaultChords,
  desktopPageZoomAction,
  isTerminalEditShortcut,
  isTerminalFontShortcut,
  type ShortcutId,
} from "./desktop-defaults.ts";
import { desktopFontCharacter, macosShiftBracket, windowsTabCharacter } from "./key-character.ts";
import {
  DESKTOP_TERMINAL_EXIT,
  matchesTerminalExit,
  WEB_TERMINAL_EXIT_CANDIDATES,
  type DesktopTerminalExit,
} from "./terminal-focus.ts";
import {
  isWebHostKey,
  matchWebShortcut,
  webShortcutChord,
  type WebKeyboardHost,
} from "./web-shortcuts.ts";

type Binding = {
  action: ShortcutId;
  scope: BindingScope | "application";
  trigger: ShortcutTrigger;
  origin: "default" | "user" | "terminal";
  allowProgramInput?: boolean | undefined;
};

export type BindingIssue =
  | "fixed"
  | "unsupported-scope"
  | "host-reserved"
  | "host-reservation-unknown"
  | "terminal-exit-reserved"
  | "protected-input"
  | "confirm-program-input"
  | "possible-conflict"
  | "conflict";

export interface ShortcutBindingEnvironment {
  readonly host: KeyboardPreferences["host"];
  readonly platform: KeyboardPlatform;
  readonly apple?: boolean;
  readonly browser?: WebKeyboardHost["browser"];
  readonly layout?: ReadonlyMap<string, string> | undefined;
  readonly terminalExit?: DesktopTerminalExit | undefined;
}

export interface EffectiveShortcutBindings {
  readonly bindings: readonly Binding[];
  readonly terminalPasses: readonly Binding[];
  readonly issues: ReadonlyMap<
    ShortcutId,
    { reason: BindingIssue; conflicts: readonly ShortcutId[] }
  >;
}

/** Recorded event and layout used only for live editing preview. Saved configuration still stores only ShortcutOverride. */
export interface ShortcutObservation {
  readonly action: ShortcutId;
  readonly press: ShortcutPress;
  readonly layout: ShortcutBindingEnvironment["layout"];
}

interface ShortcutImportContext {
  readonly terminalExit: DesktopTerminalExit | undefined;
}

export function isFixedShortcut(
  action: ShortcutId,
  { host, platform }: ShortcutBindingEnvironment,
): boolean {
  return (
    action === "enter-terminal-input" ||
    action === "leave-terminal-input" ||
    ((action === "copy" || action === "paste") && (host === "web" || platform === "macos"))
  );
}

export function shortcutBindingScopes(
  action: ShortcutId,
  environment: ShortcutBindingEnvironment,
): readonly BindingScope[] {
  if (isFixedShortcut(action, environment)) return [];
  if (isTerminalEditShortcut(action) && environment.platform !== "macos") return [];
  const scope = DESKTOP_DEFAULTS[action][0];
  if (scope === "search" || scope === "pane-entry") return [];
  if (scope === "terminal" || environment.host === "web") return ["terminal"];
  return ["workbench", "terminal"];
}

function defaultScope(
  action: ShortcutId,
  environment: ShortcutBindingEnvironment,
): Binding["scope"] {
  const { host, platform } = environment;
  if (host === "web" || DESKTOP_DEFAULTS[action][0] === "terminal") return "terminal";
  if (platform !== "macos" && action === "settings") return "workbench";
  return "application";
}

function defaultBindings(action: ShortcutId, environment: ShortcutBindingEnvironment): Binding[] {
  const { host, platform, apple = platform === "macos" } = environment;
  if (
    isFixedShortcut(action, environment) ||
    shortcutBindingScopes(action, environment).length === 0
  )
    return [];
  const chords =
    (host === "desktop" || isTerminalEditShortcut(action)) && platform !== "other"
      ? desktopDefaultChords(action, platform)
      : [webShortcutChord(action, apple, environment.browser)];
  const scope = defaultScope(action, environment);
  return chords.flatMap((chord) => {
    const trigger = chord && triggerFromDefault(chord);
    if (!trigger) return [];
    // Web default table uses KeyX notation for display characters; actual matching follows shared Web character resolution.
    const effectiveTrigger: ShortcutTrigger =
      host === "web" && trigger.kind === "physical" && /^Key[A-Z]$/.test(trigger.code)
        ? {
            kind: "character",
            key: trigger.code.slice(3).toLowerCase(),
            modifiers: trigger.modifiers,
          }
        : trigger;
    return [{ action, scope, trigger: effectiveTrigger, origin: "default" as const }];
  });
}

function reservedByHost(press: ShortcutPress, environment: ShortcutBindingEnvironment): boolean {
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
  return (
    ((environment.terminalExit ?? DESKTOP_TERMINAL_EXIT) === DESKTOP_TERMINAL_EXIT &&
      matchesTerminalExit(press, DESKTOP_TERMINAL_EXIT)) ||
    (platform === "macos" && press.metaKey && !press.ctrlKey && /^[hqcv]$/i.test(press.key)) ||
    (platform !== "macos" && press.altKey && press.key === "F4")
  );
}

function overlapsTerminalExit(
  trigger: ShortcutTrigger,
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

function unsafeOverride(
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

function reservedTerminalPass(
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

function userBindings(override: ShortcutOverride): Binding[] {
  if (override.kind !== "bind") return [];
  return [override.trigger, ...(override.aliases ?? [])].map((trigger) => ({
    action: override.action,
    origin: "user",
    scope: override.scope,
    trigger,
    allowProgramInput: override.allowProgramInput,
  }));
}

function scopesOverlap(first: Binding["scope"], second: Binding["scope"]): boolean {
  return first === second || first === "application" || second === "application";
}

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

function inferredDefault(
  binding: Binding,
  environment: ShortcutBindingEnvironment,
  press: ShortcutPress,
) {
  return (
    binding.trigger.kind === "character" &&
    press.key !== binding.trigger.key &&
    (Boolean(windowsTabDigit(binding, environment)) ||
      fontUsesLayout(binding, environment) ||
      macosTabBracket(binding, environment, press) === binding.trigger.key)
  );
}

function observedDefaultOverlap(
  first: Binding,
  second: Binding,
  environment: ShortcutBindingEnvironment,
  observation: ShortcutObservation | undefined,
) {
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

function possibleImportedDefaultOverlap(
  first: Binding,
  second: Binding,
  environment: ShortcutBindingEnvironment,
) {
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

export function resolveShortcutBindings(
  environment: ShortcutBindingEnvironment,
  supported: Iterable<ShortcutId>,
  overrides: readonly ShortcutOverride[],
  hasDefault: (action: ShortcutId) => boolean = () => true,
  observation?: ShortcutObservation,
  imported?: ShortcutImportContext,
): EffectiveShortcutBindings {
  const issues = new Map<ShortcutId, { reason: BindingIssue; conflicts: ShortcutId[] }>();
  const terminalPasses: Binding[] = [];
  const overridesByAction = new Map<ShortcutId, ShortcutOverride>();
  for (const item of overrides) {
    if (overridesByAction.has(item.action)) {
      issues.set(item.action, { reason: "conflict", conflicts: [item.action] });
    } else overridesByAction.set(item.action, item);
  }
  const candidates = Array.from(new Set(supported)).flatMap((id) => {
    if (issues.has(id)) return [];
    const override = overridesByAction.get(id);
    const defaults = hasDefault(id) ? defaultBindings(id, environment) : [];
    if (!override) return defaults;
    const custom = userBindings(override);
    const observed =
      observation?.action === id && observation.layout === environment.layout
        ? observation.press
        : undefined;
    const reason = isFixedShortcut(id, environment)
      ? "fixed"
      : !shortcutBindingScopes(id, environment).includes(override.scope)
        ? "unsupported-scope"
        : (reservedTerminalPass(override, environment, imported) ??
          custom
            .map((binding): BindingIssue | undefined => {
              const press = projectedShortcutPress(binding.trigger, environment.layout);
              return unsafeOverride(press, binding, environment, observed, imported !== undefined);
            })
            .find((issue) => issue !== undefined));
    if (!reason) {
      if (override.kind === "bind" && override.keepDefault) return defaults.concat(custom);
      terminalPasses.push(...defaults.filter(({ scope }) => scope !== "workbench"));
      if (override.kind === "terminal")
        terminalPasses.push(
          ...override.triggers.map((trigger): Binding => ({
            action: id,
            scope: "terminal",
            trigger,
            origin: "terminal",
          })),
        );
      return custom;
    }
    issues.set(id, { reason, conflicts: [] });
    return [];
  });

  function conflict(id: ShortcutId, other: ShortcutId, reason: "conflict" | "possible-conflict") {
    const current = issues.get(id);
    issues.set(id, {
      reason: current?.reason === "conflict" ? "conflict" : reason,
      conflicts: [...new Set([...(current?.conflicts ?? []), other])],
    });
  }

  function overlap(first: Binding, second: Binding) {
    if (!scopesOverlap(first.scope, second.scope)) return;
    if (
      shortcutTriggersOverlap(first.trigger, second.trigger, environment.layout) ||
      observedDefaultOverlap(first, second, environment, observation) ||
      observedDefaultOverlap(second, first, environment, observation)
    )
      return "conflict";
    if (
      imported &&
      (possibleImportedDefaultOverlap(first, second, environment) ||
        possibleImportedDefaultOverlap(second, first, environment))
    )
      return "possible-conflict";
  }

  for (const [index, binding] of candidates.entries()) {
    for (const other of candidates.slice(index + 1)) {
      if (binding.origin === "user" || other.origin === "user") {
        const reason = overlap(binding, other);
        if (reason) {
          conflict(binding.action, other.action, reason);
          conflict(other.action, binding.action, reason);
        }
      }
    }
    for (const pass of terminalPasses) {
      if (pass.origin !== "terminal") continue;
      const reason = overlap(binding, pass);
      if (reason) conflict(binding.action, pass.action, reason);
    }
  }
  // When a rebindable action has no executable target or conflicts, declared terminal bindings pass back through to the program.
  terminalPasses.push(
    ...candidates.filter(({ origin, scope }) => origin === "user" && scope === "terminal"),
  );
  return {
    bindings: candidates.filter(({ action }) => !issues.has(action)),
    terminalPasses,
    issues,
  };
}

export function explicitlyPassesShortcut(
  effective: EffectiveShortcutBindings,
  environment: ShortcutBindingEnvironment,
  press: ShortcutPress,
): boolean {
  if (
    isHardProtectedShortcut(press) ||
    reservedByHost(press, environment) ||
    (environment.host === "desktop" &&
      matchesTerminalExit(press, environment.terminalExit ?? DESKTOP_TERMINAL_EXIT))
  )
    return false;
  return effective.terminalPasses.some((binding) => {
    return matchesBinding(binding, environment, press);
  });
}

function matchesBinding(
  binding: Binding,
  environment: ShortcutBindingEnvironment,
  press: ShortcutPress,
) {
  if (
    environment.host === "web" &&
    binding.origin === "default" &&
    !isTerminalEditShortcut(binding.action)
  )
    return (
      matchWebShortcut(
        press,
        environment.apple ?? environment.platform === "macos",
        environment.layout?.get(press.code),
        environment.browser,
      ) === binding.action
    );
  const desktopDefault = environment.host === "desktop" && binding.origin === "default";
  const { trigger } = binding;
  if (desktopDefault && trigger.kind === "physical" && trigger.code.startsWith("Numpad")) {
    const name = trigger.code.slice(6);
    const key = name === "Add" ? "+" : name === "Subtract" ? "-" : name;
    if (press.key !== key) return false;
  }
  const mapped = environment.layout?.get(press.code);
  const character = windowsTabDigit(binding, environment)
    ? windowsTabCharacter(press.key, mapped)
    : fontUsesLayout(binding, environment)
      ? desktopFontCharacter(press.key, mapped, press.shiftKey)
      : (macosTabBracket(binding, environment, press) ?? press.character);
  return matchesShortcutTrigger(trigger, press, desktopDefault ? (character ?? "") : press.key);
}

export function matchEffectiveShortcut(
  effective: EffectiveShortcutBindings,
  environment: ShortcutBindingEnvironment,
  scope: BindingScope,
  press: ShortcutPress,
  canExecute: (action: ShortcutId) => boolean,
): ShortcutId | undefined {
  if (isHardProtectedShortcut(press)) return;
  if (environment.host === "web" && reservedByHost(press, environment)) return;
  if (
    environment.host === "desktop" &&
    scope === "terminal" &&
    matchesTerminalExit(press, environment.terminalExit ?? DESKTOP_TERMINAL_EXIT)
  )
    return;
  if (
    scope === "terminal" &&
    effective.terminalPasses.some(
      (binding) => binding.origin === "terminal" && matchesBinding(binding, environment, press),
    )
  )
    return;
  const matches = effective.bindings.filter((binding) => {
    if (!scopesOverlap(binding.scope, scope)) return false;
    if (binding.origin === "user" && unsafeOverride(press, binding, environment)) return false;
    return matchesBinding(binding, environment, press);
  });
  // Existing explicit bindings matched by delivered character take precedence over defaults inferred from base keys. Other dual matches are still allowed.
  const explicit = matches.some(({ origin }) => origin === "user");
  const eligible = explicit
    ? matches.filter((binding) => !inferredDefault(binding, environment, press))
    : matches;
  const ids = Array.from(new Set(eligible.map(({ action }) => action)));
  if (ids.length === 1 && ids[0] !== undefined && canExecute(ids[0])) return ids[0];
}
