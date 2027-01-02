import {
  inferredDefault,
  matchesBinding,
  observedDefaultOverlap,
  possibleImportedDefaultOverlap,
} from "./binding-match.ts";
import { reservedByHost, reservedTerminalPass, unsafeOverride } from "./binding-safety.ts";
import type {
  BindingScope,
  KeyboardPreferences,
  KeyboardPlatform,
  ShortcutOverride,
  ShortcutTrigger,
} from "./binding-schema.ts";
import {
  isHardProtectedShortcut,
  projectedShortcutPress,
  shortcutTriggersOverlap,
  triggerFromDefault,
  type ShortcutPress,
} from "./binding-trigger.ts";
import {
  DESKTOP_DEFAULTS,
  desktopDefaultChords,
  FIND_SHORTCUTS,
  isTerminalEditShortcut,
  type ShortcutId,
} from "./desktop-defaults.ts";
import {
  DESKTOP_TERMINAL_EXIT,
  matchesTerminalExit,
  type DesktopTerminalExit,
} from "./terminal-focus.ts";
import { webShortcutChord, type WebKeyboardHost } from "./web-shortcuts.ts";

export type Binding = {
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

export interface ShortcutImportContext {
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

/** What has the focus tells these apart, so one key for them is no conflict. */
function mayShareKey(actions: readonly ShortcutId[]): boolean {
  return actions.length > 1 && actions.every((action) => FIND_SHORTCUTS.includes(action));
}

function scopesOverlap(first: Binding["scope"], second: Binding["scope"]): boolean {
  return first === second || first === "application" || second === "application";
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
    if (mayShareKey([first.action, second.action])) return;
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
  if (mayShareKey(ids)) return FIND_SHORTCUTS.find((id) => ids.includes(id) && canExecute(id));
  if (ids.length === 1 && ids[0] !== undefined && canExecute(ids[0])) return ids[0];
}
