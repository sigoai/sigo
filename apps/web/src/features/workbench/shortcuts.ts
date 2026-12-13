import { runCommand } from "@sigo/commands";
import {
  desktopPageZoomAction,
  explicitlyPassesShortcut,
  isAppleKeyboard,
  isHardProtectedShortcut,
  isNavigationShortcut,
  isPaletteEntry,
  isTerminalEditShortcut,
  isTerminalViewShortcut,
  matchEffectiveShortcut,
  matchesTerminalEntry,
  resolveDesktopShortcut,
  TERMINAL_EDIT_SHORTCUTS,
  type ShortcutId,
} from "@sigo/keymap";
import type { DesktopPageZoom } from "@sigo/keymap/desktop-contract";
import { createStore } from "@sigo/state";
import { useStore } from "@sigo/state/react";
import { use, useLayoutEffect, useEffectEvent } from "react";

import { toast } from "../../ui/index.ts";
import type { DesktopWorkbench } from "../desktop/desktop-workbench.ts";
import {
  readShortcutOverrides,
  readTerminalExit,
  subscribeKeyboardPreferences,
} from "../settings/terminal-keyboard-preferences.ts";
import { startDesktopShortcuts } from "./desktop-shortcuts.ts";
import { getKeyboardLayout, subscribeKeyboardLayout } from "./keyboard-layout.ts";
import {
  createShortcutConfiguration,
  type ShortcutConfiguration,
} from "./shortcut-configuration.ts";
import {
  confirmOptionLayoutKey,
  confirmedOptionKey,
  observeOptionSide,
  optionModeForInput,
  resetOptionLayout,
} from "./terminal-option-keys.ts";
import { WindowSceneRole } from "./window-scene.ts";
import {
  commandLabel,
  WORKBENCH_COMMANDS,
  type WorkbenchCommandContext,
} from "./workbench-commands.ts";
import { useOptionalWorkbenchStores, type WorkbenchStores } from "./workbench-stores.tsx";

export const isApple = isAppleKeyboard(navigator.userAgent);

export interface RegisteredShortcut {
  run(): void | false;
  available: boolean;
  availableNow: (() => boolean) | undefined;
  sidebarCollapsed: boolean;
  target: string | undefined;
  targetLabel?: string | undefined;
  unavailableReason?: string | undefined;
}

type ShortcutHandlers = Map<ShortcutId, Set<RegisteredShortcut>>;

const standaloneHandlers: ShortcutHandlers = new Map();
// One host key listener routes events to the Workbench containing document focus.
const mountedScopes = new Set<WorkbenchStores>();
let layoutConfirmed: ReadonlySet<ShortcutId> = new Set();
let layout: ReadonlyMap<string, string> | undefined;
let desktopBindings = false;

export function attachWorkbenchShortcuts(stores: WorkbenchStores) {
  mountedScopes.add(stores);
  changed();
  return () => {
    mountedScopes.delete(stores);
    changed();
  };
}

function activeScope(): WorkbenchStores | undefined {
  for (const scope of mountedScopes) {
    if (scope.attachments.root?.contains(document.activeElement)) return scope;
  }
  if (mountedScopes.size === 1) return mountedScopes.values().next().value;
}

function register(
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

function shortcutTarget(id: ShortcutId, stores = activeScope()) {
  const targets = stores?.attachments.shortcutHandlers.get(id) ?? standaloneHandlers.get(id);
  if (targets?.size === 1) return targets.values().next().value;
}

const pageZoomKey = Symbol();
let nativePasteGesture: { target: EventTarget; identity: string } | undefined;
const consumedKeys = new Map<string, ShortcutId | typeof pageZoomKey | null>();
// Grant permission only for this DOM event; key repeat and release belong to the terminal view that received keydown.
const forwardedHostKeys = new WeakSet<KeyboardEvent>();
const editingKeys = new WeakMap<KeyboardEvent, (typeof TERMINAL_EDIT_SHORTCUTS)[number]>();

export function isForwardedHostKey(event: KeyboardEvent): boolean {
  return forwardedHostKeys.has(event);
}

export const terminalKeyPolicy = {
  legacyEdit: (event: KeyboardEvent) => editingKeys.get(event),
  optionMode: () => optionModeForInput(desktopBindings ? "desktop" : "web"),
  optionKey: confirmedOptionKey,
  optionSideObserved: (side: "left" | "right") =>
    observeOptionSide(desktopBindings ? "desktop" : "web", side),
};

interface TerminalKeyboardState {
  isComposing(): boolean;
  hasFocus?: () => boolean;
  forwardCopy?: (event: KeyboardEvent) => boolean;
}

const terminalCompositions = new WeakMap<EventTarget, TerminalKeyboardState>();
const standaloneTargets = createStore<ReadonlyMap<ShortcutId, RegisteredShortcut>>(() => new Map());
let configuration = createShortcutConfiguration(false, [], []);
const configurations = createStore(() => configuration);
const hostTargets = createStore(activeActionTargets);
/** Comma-joined action set used to compute current bindings (for change comparison). */
let boundActions = "";
let bindingsQueued = false;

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

function refreshBindings() {
  computeBindings();
}

function activeActionTargets() {
  return activeScope()?.chromeStore.getState().shortcutTargets ?? standaloneTargets.getState();
}

function changed(stores?: WorkbenchStores) {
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

function scheduleBindings() {
  if (bindingsQueued || actionKeys() === boundActions) return;
  bindingsQueued = true;
  queueMicrotask(() => {
    bindingsQueued = false;
    if (actionKeys() !== boundActions) computeBindings();
  });
}

function actionKeys() {
  return Array.from(activeActionTargets().keys()).join(",");
}

function consume(event: KeyboardEvent) {
  event.preventDefault();
  event.stopPropagation();
}

/** Global capture layer and terminal focus actions share the viewport's true composition state. */
export function registerTerminalComposition(
  viewport: HTMLElement,
  isComposing: () => boolean,
  hasFocus?: () => boolean,
  forwardCopy?: (event: KeyboardEvent) => boolean,
) {
  terminalCompositions.set(viewport, {
    isComposing,
    ...(hasFocus && { hasFocus }),
    ...(forwardCopy && { forwardCopy }),
  });
  return () => {
    terminalCompositions.delete(viewport);
  };
}

export function isComposingKey(event: KeyboardEvent): boolean {
  return event.isComposing || event.keyCode === 229;
}

export function canRunShortcut(event: KeyboardEvent): boolean {
  return (
    !event.defaultPrevented &&
    event.cancelable &&
    !isComposingKey(event) &&
    !event.composedPath().some((target) => terminalCompositions.get(target)?.isComposing()) &&
    !isHardProtectedShortcut({
      ...shortcutPress(event),
      altGraph: event.getModifierState("AltGraph"),
    })
  );
}

function keyIdentity(event: KeyboardEvent): string | undefined {
  if (event.code && event.code !== "Unidentified") return event.code;
  if (event.key === "Enter") return event.location === 3 ? "NumpadEnter" : "Enter";
  if (/^(?:Escape|Arrow(?:Up|Down|Left|Right)|F\d{1,2})$/.test(event.key)) return event.key;
  return undefined;
}

/** Preserve native behavior on initial keydown (e.g. Enter activating a button); repeats and keyup remain owned by the current control. */
export function retainFocusKey(event: KeyboardEvent): boolean {
  const identity = keyIdentity(event);
  if (!identity || event.repeat || !canRunShortcut(event)) return false;
  consumedKeys.set(identity, null);
  return true;
}

/** Viewport focus actions are matched by the viewport; post-keydown ownership still tracks at the window level. */
export function consumeFocusKey(event: KeyboardEvent): boolean {
  if (!retainFocusKey(event)) return false;
  consume(event);
  return true;
}

function onKeyDown(
  event: KeyboardEvent,
  desktopMatch: ReturnType<typeof startDesktopShortcuts>["match"] | undefined,
  zoom: DesktopWorkbench["shortcuts"]["zoom"],
) {
  nativePasteGesture = undefined;
  const target = event.target;
  if (
    target instanceof HTMLElement &&
    target === document.activeElement &&
    target.isConnected &&
    target.hasAttribute("data-shortcut-diagnostic-active") &&
    target.closest("[hidden], [inert]") === null &&
    document.hasFocus() &&
    !document.hidden
  )
    return;
  const identity = keyIdentity(event);
  if (!identity) return;
  const terminal = terminalInputScope(event);
  const terminalViewport =
    terminal || (event.target instanceof Element && isTerminalOutput(event.target));
  if (event.repeat) {
    const consumed = consumedKeys.get(identity);
    if (consumed === undefined) return;
    if (consumed === pageZoomKey) {
      if (!terminalViewport && zoom && canRunShortcut(event)) dispatchPageZoom(event, zoom);
      consume(event);
      return;
    }
    // Ownership is decided at keydown; composition or focus changes only affect whether the action may repeat.
    const repeatAction =
      consumed !== null &&
      (isNavigationShortcut(consumed) || isTerminalViewShortcut(consumed)) &&
      canRunShortcut(event) &&
      (desktopMatch ? desktopMatch(event).action : terminal && matchWebAction(event)) === consumed;
    consume(event);
    if (repeatAction) runShortcut(consumed);
    if (desktopMatch && consumed === "paste" && nativePasteChord(event) && target)
      nativePasteGesture = { target, identity };
    return;
  }
  consumedKeys.delete(identity);
  if (!canRunShortcut(event)) return;
  if (!terminalViewport && zoom && dispatchPageZoom(event, zoom)) {
    consumedKeys.set(identity, pageZoomKey);
    consume(event);
    return;
  }
  if (event.target && terminalCompositions.has(event.target) && matchesTerminalEntry(event)) return;
  const desktop = desktopMatch?.(event);
  if (terminal) confirmOptionLayoutKey(event, layout);
  const id = desktop
    ? (desktop.action ??
      (terminal && desktopSystemPaste(event) ? "paste" : undefined) ??
      (terminal && desktop.systemCopy ? "copy" : undefined))
    : terminal
      ? matchWebAction(event)
      : matchWebWorkbenchAction(event);
  if (terminal && id && isTerminalEditShortcut(id)) {
    editingKeys.set(event, id);
    forwardedHostKeys.add(event);
    return;
  }
  if (!id || !runShortcut(id)) {
    if (
      terminal &&
      desktop?.systemCopy &&
      terminalKeyboardState(document.activeElement)?.forwardCopy?.(event)
    ) {
      consumedKeys.set(identity, null);
      consume(event);
      return;
    }
    if (
      terminal &&
      (desktop?.forwardSidebar ||
        (configuration.environment.platform === "macos" &&
          resolveDesktopShortcut(shortcutPress(event), "macos", TERMINAL_EDIT_SHORTCUTS)) ||
        (!desktop &&
          explicitlyPassesShortcut(
            configuration.effective,
            configuration.environment,
            shortcutPress(event),
          )))
    )
      forwardedHostKeys.add(event);
    return;
  }
  consumedKeys.set(identity, id);
  if (desktop && terminal && target && id === "paste" && nativePasteChord(event))
    nativePasteGesture = { target, identity };
  consume(event);
}

/** Electron terminal input uses the native clipboard directly; other editable areas preserve system paste. */
function desktopSystemPaste(event: KeyboardEvent) {
  return (
    configuration.environment.platform === "macos" &&
    event.metaKey &&
    !event.ctrlKey &&
    !event.altKey &&
    !event.shiftKey &&
    event.key.toLowerCase() === "v"
  );
}

function nativePasteChord(event: KeyboardEvent) {
  if (desktopSystemPaste(event)) return true;
  return (
    configuration.environment.platform !== "macos" &&
    event.ctrlKey &&
    !event.altKey &&
    !event.metaKey &&
    event.key.toLowerCase() === "v"
  );
}

function shortcutPress(event: KeyboardEvent) {
  return {
    key: event.key,
    code: event.code,
    ctrlKey: event.ctrlKey,
    altKey: event.altKey,
    metaKey: event.metaKey,
    shiftKey: event.shiftKey,
  };
}

function matchWebAction(event: KeyboardEvent) {
  return matchEffectiveShortcut(
    configuration.effective,
    configuration.environment,
    "terminal",
    shortcutPress(event),
    (id) => isTerminalEditShortcut(id) || shortcutAvailableNow(id),
  );
}

/** Web workbench shortcuts outside editors: root search, Next needs you while Peek is loading, and Scratch controls. */
function matchWebWorkbenchAction(event: KeyboardEvent) {
  const target = event.target;
  const peekRoot = target instanceof Element && target.matches(".terminal-peek");
  const inScratch = target instanceof Element && target.closest(".scratch-sheet") !== null;
  const inPeek =
    target instanceof Element &&
    target.closest('.file-peek-sheet, [data-slot="file-peek"], .terminal-peek') !== null;
  if (
    !peekRoot &&
    !inPeek &&
    target instanceof Element &&
    target.closest(
      "input, textarea, select, [contenteditable]:not([contenteditable=false]), [role=textbox], [role=dialog]:not(.scratch-sheet):not(.file-peek-sheet):not(.terminal-peek), [role=menu], [role=alertdialog]",
    )
  )
    return undefined;
  if (
    inPeek &&
    target instanceof Element &&
    target.closest(
      "input, textarea, select, [contenteditable]:not([contenteditable=false]), [role=textbox], [role=menu], [role=alertdialog]",
    )
  )
    return undefined;
  return matchEffectiveShortcut(
    configuration.effective,
    configuration.environment,
    "terminal",
    shortcutPress(event),
    (id) =>
      (id === "toggle-scratch" ||
        // Root search (ADR-0065) works from anywhere outside editors and dialogs, Workspaces included.
        id === "command-palette" ||
        (inScratch && id === "toggle-pane-zoom") ||
        (peekRoot ? id === "next-attention" : !inPeek && id === "toggle-files")) &&
      shortcutAvailableNow(id),
  );
}

function terminalInputScope(event: KeyboardEvent): boolean {
  const target = event.target;
  return (
    target instanceof HTMLElement && target === document.activeElement && isTerminalInput(target)
  );
}

function terminalKeyboardState(element: Element | null): TerminalKeyboardState | undefined {
  for (let parent = element; parent; parent = parent.parentElement) {
    const state = terminalCompositions.get(parent);
    if (state) return state;
  }
}

function isTerminalInput(element: Element | null): boolean {
  if (!element || element.closest("[inert], [hidden]")) return false;
  return (
    terminalKeyboardState(element)?.hasFocus?.() ??
    element.closest("[data-terminal-input-active]") !== null
  );
}

function isTerminalOutput(element: Element): boolean {
  return (
    element === document.activeElement &&
    terminalCompositions.get(element)?.hasFocus !== undefined &&
    element.closest("[inert], [hidden]") === null
  );
}

function dispatchPageZoom(
  event: KeyboardEvent,
  zoom: (action: DesktopPageZoom) => Promise<void>,
): boolean {
  const action = desktopPageZoomAction(event, isApple);
  if (!action) return false;
  void zoom(action).catch(() => toast.error("Could not adjust page zoom."));
  return true;
}

function onKeyUp(event: KeyboardEvent) {
  const identity = keyIdentity(event);
  if (nativePasteGesture?.identity === identity) nativePasteGesture = undefined;
  if (identity && consumedKeys.delete(identity)) consume(event);
}

/** Consume only the single subsequent paste event on the same input target from this native paste gesture. */
export function consumeNativePaste(event: Event): boolean {
  if (!nativePasteGesture || nativePasteGesture.target !== event.target) return false;
  nativePasteGesture = undefined;
  return true;
}

function resetConsumedKeys() {
  nativePasteGesture = undefined;
  consumedKeys.clear();
}

function commandPlatform(): WorkbenchCommandContext["platform"] {
  const { platform } = configuration.environment;
  return platform === "other" ? "linux" : platform;
}

/** Context for reading Commands outside React (native menu titles): handlers of the focused Workbench. */
function commandContext(stores?: WorkbenchStores): WorkbenchCommandContext {
  return {
    platform: commandPlatform(),
    handler: (command) => shortcutTarget(command, stores),
    localComputer: false,
    botsHidden: false,
  };
}

function executeShortcut(
  id: ShortcutId,
  stores?: WorkbenchStores,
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
        run: () => target.run(),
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

function terminalIsComposing() {
  return terminalKeyboardState(document.activeElement)?.isComposing() ?? false;
}

/** Start listening for shortcuts; returns a stop function (for tests). Call only once per page. */
export function startShortcuts(
  desktop: Pick<DesktopWorkbench, "shortcuts"> | undefined,
): () => void {
  desktopBindings = desktop !== undefined;
  refreshBindings();
  const stopPreferences = subscribeKeyboardPreferences(() => {
    refreshBindings();
  });
  const stopWebLayout = desktop
    ? undefined
    : subscribeKeyboardLayout(() => {
        const next = getKeyboardLayout();
        if (
          next === layout ||
          (next &&
            layout?.size === next.size &&
            Array.from(next).every(([code, key]) => layout?.get(code) === key))
        )
          return;
        layout = next;
        resetOptionLayout();
        refreshBindings();
      });
  const native =
    desktop &&
    startDesktopShortcuts(desktop.shortcuts, {
      available: (id) => shortcutTarget(id)?.available ?? false,
      isTerminalInput,
      isTerminalOutput,
      match: (press, scope, palette, viewportOnly) =>
        matchEffectiveShortcut(
          configuration.effective,
          configuration.environment,
          scope,
          press,
          (id) =>
            (!viewportOnly || isTerminalViewShortcut(id)) &&
            (!palette || isPaletteEntry(id)) &&
            (isTerminalEditShortcut(id) ? scope === "terminal" : shortcutAvailableNow(id)),
        ),
      passes: (press) =>
        explicitlyPassesShortcut(configuration.effective, configuration.environment, press) ||
        // Meta never goes to PTY by default; recognized font-size and scrollback combos still retain the raw key when unavailable.
        (configuration.environment.platform === "macos" &&
          press.metaKey &&
          matchEffectiveShortcut(
            configuration.effective,
            configuration.environment,
            "terminal",
            press,
            isTerminalViewShortcut,
          ) !== undefined),
      labels: (id) => configuration.labels(id),
      run: executeShortcut,
      isComposing: terminalIsComposing,
      subscribe: (listener) => {
        const stopTargets = hostTargets.subscribe(listener);
        const stopBindings = configurations.subscribe(listener);
        return () => {
          stopTargets();
          stopBindings();
        };
      },
      title: (id) => commandLabel(id, commandContext()),
      layoutChanged: (confirmed, next) => {
        if (layout !== next) resetOptionLayout();
        layoutConfirmed = confirmed;
        layout = next;
        refreshBindings();
      },
    });
  const keydown = (event: KeyboardEvent) =>
    onKeyDown(event, native?.match, desktop?.shortcuts.zoom);
  window.addEventListener("keydown", keydown, true);
  window.addEventListener("keyup", onKeyUp, true);
  window.addEventListener("blur", resetConsumedKeys);
  window.addEventListener("focusin", scheduleBindings);
  return () => {
    stopWebLayout?.();
    native?.stop();
    stopPreferences();
    layoutConfirmed = new Set();
    layout = undefined;
    resetOptionLayout();
    desktopBindings = false;
    refreshBindings();
    window.removeEventListener("keydown", keydown, true);
    window.removeEventListener("keyup", onKeyUp, true);
    window.removeEventListener("blur", resetConsumedKeys);
    window.removeEventListener("focusin", scheduleBindings);
    resetConsumedKeys();
  };
}

/** Only the single currently available target executes the action. */
export function useShortcut(
  id: ShortcutId,
  handler: () => void | false,
  {
    available = true,
    availableNow,
    registered = true,
    sidebarCollapsed = false,
    target,
    targetLabel,
    unavailableReason,
  }: {
    available?: boolean;
    availableNow?: () => boolean;
    registered?: boolean;
    sidebarCollapsed?: boolean;
    target?: string;
    targetLabel?: string;
    unavailableReason?: string;
  } = {},
): void {
  const stores = useOptionalWorkbenchStores();
  const run = useEffectEvent(handler);
  const role = use(WindowSceneRole);
  const checkAvailability = useEffectEvent(() => availableNow?.() ?? available);
  const checksAvailability = availableNow !== undefined;
  useLayoutEffect(
    () =>
      registered && role === "active"
        ? register(
            id,
            {
              run: () => run(),
              available,
              availableNow: checksAvailability ? () => checkAvailability() : undefined,
              sidebarCollapsed,
              target,
              targetLabel,
              unavailableReason,
            },
            stores,
          )
        : undefined,
    [
      id,
      available,
      checksAvailability,
      registered,
      role,
      sidebarCollapsed,
      target,
      targetLabel,
      unavailableReason,
      stores,
    ],
  );
}

export function useShortcutTargets() {
  const stores = useOptionalWorkbenchStores();
  const scoped = useStore<
    { shortcutTargets?: ReadonlyMap<ShortcutId, RegisteredShortcut> | undefined },
    ReadonlyMap<ShortcutId, RegisteredShortcut> | undefined
  >(stores?.chromeStore ?? emptyChromeStore, ({ shortcutTargets }) => shortcutTargets);
  const standalone = useStore(standaloneTargets, (targets) => targets);
  return scoped ?? standalone;
}

const emptyChromeStore = {
  getState: () => ({ shortcutTargets: undefined }),
  getInitialState: () => ({ shortcutTargets: undefined }),
  subscribe: () => () => undefined,
};

export function readShortcutConfiguration() {
  if (actionKeys() !== boundActions) computeBindings();
  return configurations.getState();
}

export function useShortcutConfiguration() {
  return useStore(configurations, (configuration) => configuration);
}

/** Compute the primary hint once per configuration: many components subscribe (each Pane and group header), so snapshot reads avoid re-filtering bindings. */
const hints = new WeakMap<ShortcutConfiguration, Map<ShortcutId, string>>();

function readShortcutHint(current: ShortcutConfiguration, id: ShortcutId): string {
  let byId = hints.get(current);
  if (!byId) {
    byId = new Map();
    hints.set(current, byId);
  }
  let hint = byId.get(id);
  if (hint === undefined) {
    hint = current.labels(id)[0] ?? "";
    byId.set(id, hint);
  }
  return hint;
}

/**
 * Menus and toolbars share the same effective primary binding; the overview also shows aliases. Subscribe only to this hint string (SIGO-296):
 * clicking to switch Space changes the action set and recomputes the whole configuration, while components whose hint did not change avoid re-rendering.
 */
export function useShortcutHint(id: ShortcutId, _desktop?: boolean): string {
  return useStore(configurations, (configuration) => readShortcutHint(configuration, id));
}
