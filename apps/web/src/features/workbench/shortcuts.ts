import {
  desktopPageZoomAction,
  explicitlyPassesShortcut,
  isAppleKeyboard,
  isHardProtectedShortcut,
  isNavigationShortcut,
  isTerminalEditShortcut,
  isTerminalViewShortcut,
  matchEffectiveShortcut,
  matchesTerminalEntry,
  resolveDesktopShortcut,
  TERMINAL_EDIT_SHORTCUTS,
  type ShortcutId,
} from "@sigo/keymap";
import type { DesktopPageZoom } from "@sigo/keymap/desktop-contract";
import { use, useLayoutEffect, useEffectEvent, useSyncExternalStore } from "react";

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

export const isApple = isAppleKeyboard(navigator.userAgent);

interface RegisteredShortcut {
  run(): void | false;
  available: boolean;
  availableNow: (() => boolean) | undefined;
  sidebarCollapsed: boolean;
  target: string | undefined;
  targetLabel?: string | undefined;
  unavailableReason?: string | undefined;
}

const handlers = new Map<ShortcutId, Set<RegisteredShortcut>>();
let layoutConfirmed: ReadonlySet<ShortcutId> = new Set();
let layout: ReadonlyMap<string, string> | undefined;
let desktopBindings = false;
const bindingListeners = new Set<() => void>();

function register(id: ShortcutId, handler: RegisteredShortcut) {
  const targets = handlers.get(id) ?? new Set<RegisteredShortcut>();
  handlers.set(id, targets);
  targets.add(handler);
  changed();
  return () => {
    targets.delete(handler);
    if (targets.size === 0) handlers.delete(id);
    changed();
  };
}

function shortcutTarget(id: ShortcutId) {
  const targets = handlers.get(id);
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
// Notify subscribers when handlers mount or unmount: duplicate Cmd+K actions only appear while a handler is active (e.g., standalone terminal page has no Pane area).
const listeners = new Set<() => void>();

let actionTargets: ReadonlyMap<ShortcutId, RegisteredShortcut> = new Map();
let configuration = createShortcutConfiguration(false, [], []);
/** Comma-joined action set used to compute current bindings (for change comparison). */
let boundActions = "";
let bindingsQueued = false;

function computeBindings() {
  const host = desktopBindings ? "desktop" : "web";
  boundActions = actionKeys();
  configuration = createShortcutConfiguration(
    desktopBindings,
    actionTargets.keys(),
    readShortcutOverrides(host),
    layout,
    layoutConfirmed,
    readTerminalExit(host),
  );
}

function refreshBindings() {
  computeBindings();
  for (const listener of bindingListeners) listener();
}

function changed() {
  actionTargets = new Map(
    Array.from(handlers.keys()).flatMap((id) => {
      const target = shortcutTarget(id);
      return target ? [[id, target]] : [];
    }),
  );
  // Bindings depend only on "which actions have targets". Clicking to switch workspaces unregisters and re-registers a batch of shortcuts,
  // flipping the action set back and forth mid-commit: coalesce into one microtask after the commit batch (SIGO-298: recomputing per change cost ~2ms on click).
  // Readers of the configuration recompute eagerly if needed.
  if (!bindingsQueued && actionKeys() !== boundActions) {
    bindingsQueued = true;
    queueMicrotask(() => {
      bindingsQueued = false;
      if (actionKeys() !== boundActions) computeBindings();
      for (const listener of bindingListeners) listener();
    });
  }
  for (const listener of listeners) listener();
}

function actionKeys() {
  return Array.from(actionTargets.keys()).join(",");
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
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

/** Web workbench shortcuts outside editors, including Next needs you while Peek is loading. */
function matchWebWorkbenchAction(event: KeyboardEvent) {
  const target = event.target;
  const peekRoot = target instanceof Element && target.matches(".terminal-peek");
  if (
    !peekRoot &&
    target instanceof Element &&
    target.closest(
      "input, textarea, select, [contenteditable]:not([contenteditable=false]), [role=textbox], [role=dialog], [role=menu], [role=alertdialog]",
    )
  )
    return undefined;
  return matchEffectiveShortcut(
    configuration.effective,
    configuration.environment,
    "terminal",
    shortcutPress(event),
    (id) => id === (peekRoot ? "next-attention" : "toggle-files") && shortcutAvailableNow(id),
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

function executeShortcut(id: ShortcutId): "executed" | "unavailable" | "failed" {
  const target = shortcutTarget(id);
  if (!target) return "unavailable";
  try {
    if (!(target.availableNow?.() ?? target.available)) return "unavailable";
    return target.run() === false ? "unavailable" : "executed";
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
export function runShortcut(id: ShortcutId): boolean {
  return executeShortcut(id) !== "unavailable";
}

/** Actions executed after palette dismissal must still point to the target chosen at selection time. */
export function captureTargetedShortcut(id: ShortcutId): (() => boolean) | undefined {
  const registration = shortcutTarget(id);
  if (!registration?.available || registration.target === undefined) return;
  const target = registration.target;
  return () => shortcutTarget(id)?.target === target && runShortcut(id);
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
    for (const listener of listeners) listener();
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
            (!palette || id === "command-palette") &&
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
        listeners.add(listener);
        return () => void listeners.delete(listener);
      },
      sidebarCollapsed: () => shortcutTarget("toggle-sidebar")?.sidebarCollapsed ?? false,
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
  const run = useEffectEvent(handler);
  const role = use(WindowSceneRole);
  const checkAvailability = useEffectEvent(() => availableNow?.() ?? available);
  const checksAvailability = availableNow !== undefined;
  useLayoutEffect(
    () =>
      registered && role === "active"
        ? register(id, {
            run: () => run(),
            available,
            availableNow: checksAvailability ? () => checkAvailability() : undefined,
            sidebarCollapsed,
            target,
            targetLabel,
            unavailableReason,
          })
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
    ],
  );
}

export function useShortcutTargets() {
  return useSyncExternalStore(subscribe, () => actionTargets);
}

function subscribeBindings(listener: () => void) {
  bindingListeners.add(listener);
  return () => {
    bindingListeners.delete(listener);
  };
}

export function readShortcutConfiguration() {
  // Read before the microtask runs: recompute eagerly for the current action set without notifying (notification stays in the microtask).
  if (bindingsQueued && actionKeys() !== boundActions) computeBindings();
  return configuration;
}

export function useShortcutConfiguration() {
  return useSyncExternalStore(subscribeBindings, readShortcutConfiguration);
}

/** Compute the primary hint once per configuration: many components subscribe (each Pane and group header), so snapshot reads avoid re-filtering bindings. */
const hints = new WeakMap<ShortcutConfiguration, Map<ShortcutId, string>>();

function readShortcutHint(id: ShortcutId): string {
  const current = readShortcutConfiguration();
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
  return useSyncExternalStore(subscribeBindings, () => readShortcutHint(id));
}
