import { runCommand, type RightPanelSurface } from "@sigo/commands";
import type { ShortcutId } from "@sigo/keymap";
import { createStore, type StoreApi } from "@sigo/state";
import { createContext, use } from "react";

import { toast } from "../../ui/index.ts";
import {
  readShortcutOverrides,
  readTerminalExit,
} from "../settings/terminal-keyboard-preferences.ts";
import {
  SHORTCUT_COMMANDS,
  shortcutCommandLabel,
  type ShortcutCommandContext,
} from "./shortcut-commands.ts";
import {
  createShortcutConfiguration,
  type ShortcutConfiguration,
} from "./shortcut-configuration.ts";

// Shortcut registry: the one target per action for the scope that holds document focus,
// the effective keymap configuration, and execution through the shortcut Command registry.

export interface RegisteredShortcut {
  run(source?: "keyboard"): void | false;
  available: boolean;
  availableNow: (() => boolean) | undefined;
  sidebarCollapsed: boolean;
  rightPanel?: { readonly surface: RightPanelSurface; readonly open: boolean } | undefined;
  target: string | undefined;
  targetLabel?: string | undefined;
  unavailableReason?: string | undefined;
}

export interface ShortcutScopeChromeState {
  shortcutTargets: ReadonlyMap<ShortcutId, RegisteredShortcut>;
  terminalCommandRevision: number;
}

export interface ShortcutScope {
  readonly chromeStore: StoreApi<ShortcutScopeChromeState>;
  readonly attachments: {
    readonly root?: HTMLElement | undefined;
    readonly shortcutHandlers: Map<ShortcutId, Set<RegisteredShortcut>>;
    readonly terminalCommands: WeakMap<Element, Map<ShortcutId, RegisteredShortcut>>;
  };
}

export const ShortcutScopeContext = createContext<ShortcutScope | undefined>(undefined);

export function useOptionalShortcutScope(): ShortcutScope | undefined {
  return use(ShortcutScopeContext);
}

type ShortcutHandlers = Map<ShortcutId, Set<RegisteredShortcut>>;

const standaloneHandlers: ShortcutHandlers = new Map();
const standaloneTerminalCommands = new WeakMap<Element, Map<ShortcutId, RegisteredShortcut>>();
// One host key listener routes events to the scope containing document focus.
const mountedScopes = new Set<ShortcutScope>();
let layoutConfirmed: ReadonlySet<ShortcutId> = new Set();
let layout: ReadonlyMap<string, string> | undefined;
let desktopBindings = false;

export function isDesktopBindings(): boolean {
  return desktopBindings;
}

export function setDesktopBindings(desktop: boolean): void {
  desktopBindings = desktop;
}

export function getKeyboardLayout(): ReadonlyMap<string, string> | undefined {
  return layout;
}

export function setKeyboardLayout(
  confirmed: ReadonlySet<ShortcutId>,
  next: ReadonlyMap<string, string> | undefined,
): void {
  layoutConfirmed = confirmed;
  layout = next;
}

export function setKeyboardLayoutMap(next: ReadonlyMap<string, string> | undefined): void {
  layout = next;
}

export function resetKeyboardLayout(): void {
  layoutConfirmed = new Set();
  layout = undefined;
}

export function attachWorkbenchShortcuts(scope: ShortcutScope) {
  mountedScopes.add(scope);
  changed();
  return () => {
    mountedScopes.delete(scope);
    changed();
  };
}

function focusedElement() {
  return typeof document === "undefined" ? null : document.activeElement;
}

function activeScope(focus = focusedElement()): ShortcutScope | undefined {
  for (const scope of mountedScopes) {
    if (scope.attachments.root?.contains(focus)) return scope;
  }
  if (mountedScopes.size === 1) return mountedScopes.values().next().value;
}

export function register(
  id: ShortcutId,
  handler: RegisteredShortcut,
  scope: ShortcutScope | undefined,
) {
  const handlers = scope?.attachments.shortcutHandlers ?? standaloneHandlers;
  const targets = handlers.get(id) ?? new Set<RegisteredShortcut>();
  handlers.set(id, targets);
  targets.add(handler);
  changed(scope);
  return () => {
    targets.delete(handler);
    if (targets.size === 0) handlers.delete(id);
    changed(scope);
  };
}

export function registerTerminalCommand(
  viewport: HTMLElement,
  id: ShortcutId,
  handler: RegisteredShortcut,
  scope: ShortcutScope | undefined,
) {
  const terminalCommands = scope?.attachments.terminalCommands ?? standaloneTerminalCommands;
  const commands = terminalCommands.get(viewport) ?? new Map<ShortcutId, RegisteredShortcut>();
  terminalCommands.set(viewport, commands);
  commands.set(id, handler);
  function notify() {
    scope?.chromeStore.setState(({ terminalCommandRevision }) => ({
      terminalCommandRevision: terminalCommandRevision + 1,
    }));
    hostTargets.setState(new Map(activeActionTargets()), true);
  }
  notify();
  return () => {
    if (commands.get(id) !== handler) return;
    commands.delete(id);
    if (commands.size === 0) terminalCommands.delete(viewport);
    notify();
  };
}

export function terminalCommandScope(
  focus: Element | null,
  scope = activeScope(focus),
): ReadonlyMap<ShortcutId, RegisteredShortcut> | undefined {
  if (!focus?.isConnected || focus.closest("[inert], [hidden]")) return;
  const terminalCommands = scope?.attachments.terminalCommands ?? standaloneTerminalCommands;
  for (let element: Element | null = focus; element; element = element.parentElement) {
    const commands = terminalCommands.get(element);
    if (commands) return commands;
  }
}

export interface CapturedTerminalCommands {
  readonly focus: HTMLElement;
  readonly scope: ReadonlyMap<ShortcutId, RegisteredShortcut>;
  readonly available: ReadonlySet<ShortcutId>;
}

export function captureTerminalCommands(
  focus: HTMLElement | null,
  scope: ShortcutScope,
): CapturedTerminalCommands | undefined {
  const commands = terminalCommandScope(focus, scope);
  if (!focus || !commands) return;
  const available = new Set<ShortcutId>();
  for (const [id, handler] of commands) {
    if (handler.availableNow?.() ?? handler.available) available.add(id);
  }
  return { focus, scope: commands, available };
}

export function shortcutTarget(id: ShortcutId, scope = activeScope(), focus = focusedElement()) {
  const terminal = terminalCommandScope(focus, scope)?.get(id);
  if (terminal) return terminal;
  const targets = scope?.attachments.shortcutHandlers.get(id) ?? standaloneHandlers.get(id);
  if (targets?.size === 1) return targets.values().next().value;
}

export const standaloneTargets = createStore<ReadonlyMap<ShortcutId, RegisteredShortcut>>(
  () => new Map(),
);
let configuration = createShortcutConfiguration(false, [], []);
export const configurations = createStore(() => configuration);
export const hostTargets = createStore(activeActionTargets);
/** Comma-joined action set used to compute current bindings (for change comparison). */
let boundActions = "";
let bindingsQueued = false;

export function getConfiguration(): ShortcutConfiguration {
  return configuration;
}

function computeBindings() {
  const host = desktopBindings ? "desktop" : "web";
  boundActions = actionKeys();
  configuration = createShortcutConfiguration(
    desktopBindings,
    activeActionTargets().keys(),
    readShortcutOverrides(host),
    layout,
    layoutConfirmed,
    readTerminalExit(host),
  );
  configurations.setState(configuration, true);
}

export function refreshBindings() {
  computeBindings();
}

export function activeActionTargets() {
  return activeScope()?.chromeStore.getState().shortcutTargets ?? standaloneTargets.getState();
}

export function changed(scope?: ShortcutScope) {
  const handlers = scope?.attachments.shortcutHandlers ?? standaloneHandlers;
  const targets = new Map(
    Array.from(handlers).flatMap(([id, registrations]) => {
      const target = registrations.size === 1 ? registrations.values().next().value : undefined;
      return target ? [[id, target]] : [];
    }),
  );
  if (scope) scope.chromeStore.setState({ shortcutTargets: targets });
  else standaloneTargets.setState(targets, true);
  // A scene can replace several targets in one commit. Recompute bindings once after that commit.
  hostTargets.setState(activeActionTargets(), true);
  scheduleBindings();
}

export function scheduleBindings() {
  if (bindingsQueued || actionKeys() === boundActions) return;
  bindingsQueued = true;
  queueMicrotask(() => {
    bindingsQueued = false;
    if (actionKeys() !== boundActions) computeBindings();
  });
}

export function actionKeys() {
  return Array.from(activeActionTargets().keys()).join(",");
}

export function commandPlatform(): ShortcutCommandContext["platform"] {
  const { platform } = configuration.environment;
  return platform === "other" ? "linux" : platform;
}

/** Context for reading shortcut Commands outside React (native menu titles): handlers of the focused scope. */
export function commandContext(scope?: ShortcutScope): ShortcutCommandContext {
  return {
    platform: commandPlatform(),
    handler: (command) => shortcutTarget(command, scope),
  };
}

export function executeShortcut(
  id: ShortcutId,
  scope?: ShortcutScope,
  source?: "keyboard",
): "executed" | "unavailable" | "failed" {
  const target = shortcutTarget(id, scope);
  if (!target) return "unavailable";
  // Palette, keys, and native menus all run the same registered Command, which checks availability again now.
  const context: ShortcutCommandContext = {
    platform: commandPlatform(),
    handler: (command) => {
      if (command !== id) return shortcutTarget(command, scope);
      return {
        ...target,
        available: target.availableNow?.() ?? target.available,
        run: () => target.run(source),
      };
    },
  };
  try {
    return runCommand(SHORTCUT_COMMANDS, id, context).status === "executed"
      ? "executed"
      : "unavailable";
  } catch {
    toast.error("Could not confirm shortcut action result.");
    return "failed";
  }
}

export function shortcutAvailableNow(id: ShortcutId): boolean {
  const target = shortcutTarget(id);
  return target ? (target.availableNow?.() ?? target.available) : false;
}

/** Once an action has entered execution, keep it consumed so a failing raw key is not sent to the terminal. */
export function runShortcut(id: ShortcutId, scope?: ShortcutScope): boolean {
  return executeShortcut(id, scope) !== "unavailable";
}

/** Actions executed after palette dismissal must still point to the target chosen at selection time. */
export function captureTargetedShortcut(
  id: ShortcutId,
  scope?: ShortcutScope,
): (() => boolean) | undefined {
  const registration = shortcutTarget(id, scope);
  if (!registration?.available || registration.target === undefined) return;
  const target = registration.target;
  return () => shortcutTarget(id, scope)?.target === target && runShortcut(id, scope);
}

export function isShortcutTarget(id: ShortcutId, target: string): boolean {
  return shortcutTarget(id)?.target === target;
}

export function readShortcutConfiguration() {
  if (actionKeys() !== boundActions) computeBindings();
  return configurations.getState();
}

export { shortcutCommandLabel as commandLabel };
