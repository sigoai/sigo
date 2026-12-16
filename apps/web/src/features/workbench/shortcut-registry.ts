import { runCommand, type RightPanelSurface } from "@sigo/commands";
import type { ShortcutId } from "@sigo/keymap";
import { createStore } from "@sigo/state";

import { toast } from "../../ui/index.ts";
import {
  readShortcutOverrides,
  readTerminalExit,
} from "../settings/terminal-keyboard-preferences.ts";
import {
  createShortcutConfiguration,
  type ShortcutConfiguration,
} from "./shortcut-configuration.ts";
import {
  commandLabel,
  WORKBENCH_COMMANDS,
  type WorkbenchCommandContext,
} from "./workbench-commands.ts";
import type { WorkbenchStores } from "./workbench-stores.tsx";

// Shortcut registry: the one target per action for the Workbench that holds document focus,
// the effective keymap configuration, and execution through the Workbench Command registry.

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

type ShortcutHandlers = Map<ShortcutId, Set<RegisteredShortcut>>;

const standaloneHandlers: ShortcutHandlers = new Map();
const standaloneTerminalCommands = new WeakMap<Element, Map<ShortcutId, RegisteredShortcut>>();
// One host key listener routes events to the Workbench containing document focus.
const mountedScopes = new Set<WorkbenchStores>();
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

export function attachWorkbenchShortcuts(stores: WorkbenchStores) {
  mountedScopes.add(stores);
  changed();
  return () => {
    mountedScopes.delete(stores);
    changed();
  };
}

function focusedElement() {
  return typeof document === "undefined" ? null : document.activeElement;
}

function activeScope(focus = focusedElement()): WorkbenchStores | undefined {
  for (const scope of mountedScopes) {
    if (scope.attachments.root?.contains(focus)) return scope;
  }
  if (mountedScopes.size === 1) return mountedScopes.values().next().value;
}

export function register(
  id: ShortcutId,
  handler: RegisteredShortcut,
  stores: WorkbenchStores | undefined,
) {
  const handlers = stores?.attachments.shortcutHandlers ?? standaloneHandlers;
  const targets = handlers.get(id) ?? new Set<RegisteredShortcut>();
  handlers.set(id, targets);
  targets.add(handler);
  changed(stores);
  return () => {
    targets.delete(handler);
    if (targets.size === 0) handlers.delete(id);
    changed(stores);
  };
}

export function registerTerminalCommand(
  viewport: HTMLElement,
  id: ShortcutId,
  handler: RegisteredShortcut,
  stores: WorkbenchStores | undefined,
) {
  const terminalCommands = stores?.attachments.terminalCommands ?? standaloneTerminalCommands;
  const commands = terminalCommands.get(viewport) ?? new Map<ShortcutId, RegisteredShortcut>();
  terminalCommands.set(viewport, commands);
  commands.set(id, handler);
  function notify() {
    stores?.chromeStore.setState(({ terminalCommandRevision }) => ({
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
  stores = activeScope(focus),
): ReadonlyMap<ShortcutId, RegisteredShortcut> | undefined {
  if (!focus?.isConnected || focus.closest("[inert], [hidden]")) return;
  const terminalCommands = stores?.attachments.terminalCommands ?? standaloneTerminalCommands;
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
  stores: WorkbenchStores,
): CapturedTerminalCommands | undefined {
  const scope = terminalCommandScope(focus, stores);
  if (!focus || !scope) return;
  const available = new Set<ShortcutId>();
  for (const [id, handler] of scope) {
    if (handler.availableNow?.() ?? handler.available) available.add(id);
  }
  return { focus, scope, available };
}

export function shortcutTarget(id: ShortcutId, stores = activeScope(), focus = focusedElement()) {
  const terminal = terminalCommandScope(focus, stores)?.get(id);
  if (terminal) return terminal;
  const targets = stores?.attachments.shortcutHandlers.get(id) ?? standaloneHandlers.get(id);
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

export function changed(stores?: WorkbenchStores) {
  const handlers = stores?.attachments.shortcutHandlers ?? standaloneHandlers;
  const targets = new Map(
    Array.from(handlers).flatMap(([id, registrations]) => {
      const target = registrations.size === 1 ? registrations.values().next().value : undefined;
      return target ? [[id, target]] : [];
    }),
  );
  if (stores) stores.chromeStore.setState({ shortcutTargets: targets });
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

export function commandPlatform(): WorkbenchCommandContext["platform"] {
  const { platform } = configuration.environment;
  return platform === "other" ? "linux" : platform;
}

/** Context for reading Commands outside React (native menu titles): handlers of the focused Workbench. */
export function commandContext(stores?: WorkbenchStores): WorkbenchCommandContext {
  return {
    platform: commandPlatform(),
    handler: (command) => shortcutTarget(command, stores),
    localComputer: false,
    botsHidden: false,
  };
}

export function executeShortcut(
  id: ShortcutId,
  stores?: WorkbenchStores,
  source?: "keyboard",
): "executed" | "unavailable" | "failed" {
  const target = shortcutTarget(id, stores);
  if (!target) return "unavailable";
  // Palette, keys, and native menus all run the same registered Command, which checks availability again now.
  const context: WorkbenchCommandContext = {
    platform: commandPlatform(),
    handler: (command) => {
      if (command !== id) return shortcutTarget(command, stores);
      return {
        ...target,
        available: target.availableNow?.() ?? target.available,
        run: () => target.run(source),
      };
    },
    localComputer: false,
    botsHidden: false,
  };
  try {
    return runCommand(WORKBENCH_COMMANDS, id, context).status === "executed"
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
export function runShortcut(id: ShortcutId, stores?: WorkbenchStores): boolean {
  return executeShortcut(id, stores) !== "unavailable";
}

/** Actions executed after palette dismissal must still point to the target chosen at selection time. */
export function captureTargetedShortcut(
  id: ShortcutId,
  stores?: WorkbenchStores,
): (() => boolean) | undefined {
  const registration = shortcutTarget(id, stores);
  if (!registration?.available || registration.target === undefined) return;
  const target = registration.target;
  return () => shortcutTarget(id, stores)?.target === target && runShortcut(id, stores);
}

export function isShortcutTarget(id: ShortcutId, target: string): boolean {
  return shortcutTarget(id)?.target === target;
}

export function readShortcutConfiguration() {
  if (actionKeys() !== boundActions) computeBindings();
  return configurations.getState();
}

export { commandLabel };
