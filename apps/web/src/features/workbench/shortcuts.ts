import {
  explicitlyPassesShortcut,
  isNavigationShortcut,
  isPaletteEntry,
  isTerminalEditShortcut,
  isTerminalViewShortcut,
  matchesTerminalEntry,
  matchEffectiveShortcut,
  resolveDesktopShortcut,
  TERMINAL_EDIT_SHORTCUTS,
  type ShortcutId,
} from "@sigo/keymap";

import type { DesktopWorkbench } from "../desktop/desktop-workbench.ts";
import { subscribeKeyboardPreferences } from "../settings/terminal-keyboard-preferences.ts";
import { startDesktopShortcuts } from "./desktop-shortcuts.ts";
import {
  getKeyboardLayout as readKeyboardLayout,
  subscribeKeyboardLayout,
} from "./keyboard-layout.ts";
import {
  canRunShortcut,
  consumedKeys,
  consumeFocusKey as consumeFocusKeyOwned,
  consumeNativePaste as consumeNativePasteOwned,
  forwardHostKey,
  keyIdentity,
  markEditingKey,
  onKeyUp as onKeyUpOwned,
  pageZoomKey,
  resetConsumedKeys as resetConsumedKeysOwned,
  retainFocusKey as retainFocusKeyOwned,
  setNativePasteGesture,
  shortcutPress,
} from "./shortcut-key-ownership.ts";
import {
  desktopSystemPaste,
  dispatchPageZoom,
  isTerminalViewportCommand,
  matchWebAction,
  matchWebWorkbenchAction,
  nativePasteChord,
} from "./shortcut-matching.ts";
import {
  activeActionTargets,
  commandContext,
  commandLabel,
  configurations,
  executeShortcut,
  getConfiguration,
  getKeyboardLayout as getRegistryKeyboardLayout,
  hostTargets,
  refreshBindings,
  resetKeyboardLayout,
  scheduleBindings,
  setDesktopBindings,
  setKeyboardLayout,
  setKeyboardLayoutMap,
  shortcutAvailableNow,
  terminalCommandScope,
} from "./shortcut-registry.ts";
import {
  hasTerminalComposition,
  isTerminalInput,
  isTerminalOutput,
  terminalIsComposing,
  terminalKeyboardState,
} from "./terminal-keyboard-scope.ts";
import {
  confirmOptionLayoutKey as confirmOptionLayoutKeyFromMap,
  resetOptionLayout,
} from "./terminal-option-keys.ts";

export {
  attachWorkbenchShortcuts,
  captureTargetedShortcut,
  isShortcutTarget,
  readShortcutConfiguration,
  runShortcut,
  shortcutAvailableNow,
  type RegisteredShortcut,
} from "./shortcut-registry.ts";
export { isApple } from "./shortcut-matching.ts";
export { canRunShortcut, isForwardedHostKey, terminalKeyPolicy } from "./shortcut-key-ownership.ts";
export { isComposingKey, registerTerminalComposition } from "./terminal-keyboard-scope.ts";
export {
  useShortcut,
  useShortcutConfiguration,
  useShortcutHint,
  useShortcutTargets,
} from "./shortcut-hooks.ts";

// Capture-layer composition for the shortcut host: one window keydown listener decides whether the key
// belongs to a terminal, a registered Workbench Command, or passes through to the native host.

export function retainFocusKey(event: KeyboardEvent): boolean {
  return retainFocusKeyOwned(event);
}

export function consumeFocusKey(event: KeyboardEvent): boolean {
  return consumeFocusKeyOwned(event);
}

export function consumeNativePaste(event: Event): boolean {
  return consumeNativePasteOwned(event);
}

function resetConsumedKeys() {
  resetConsumedKeysOwned();
}

function onKeyUp(event: KeyboardEvent) {
  onKeyUpOwned(event);
}

function consume(event: KeyboardEvent) {
  event.preventDefault();
  event.stopPropagation();
}

function terminalInputScope(event: KeyboardEvent): boolean {
  const target = event.target;
  return (
    target instanceof HTMLElement && target === document.activeElement && isTerminalInput(target)
  );
}

function onKeyDown(
  event: KeyboardEvent,
  desktopMatch: ReturnType<typeof startDesktopShortcuts>["match"] | undefined,
  zoom: DesktopWorkbench["shortcuts"]["zoom"],
) {
  setNativePasteGesture(undefined);
  const target = event.target;
  const configuration = getConfiguration();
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
      (desktopMatch
        ? desktopMatch(event).action
        : terminal && matchWebAction(event, configuration)) === consumed;
    consume(event);
    if (repeatAction) runShortcutTarget(consumed);
    if (desktopMatch && consumed === "paste" && nativePasteChord(event, configuration) && target)
      setNativePasteGesture({ target, identity });
    return;
  }
  consumedKeys.delete(identity);
  if (!canRunShortcut(event)) return;
  if (!terminalViewport && zoom && dispatchPageZoom(event, zoom)) {
    consumedKeys.set(identity, pageZoomKey);
    consume(event);
    return;
  }
  if (event.target && hasTerminalComposition(event.target) && matchesTerminalEntry(event)) return;
  const desktop = desktopMatch?.(event);
  if (terminal) confirmOptionLayoutKey(event);
  const id = desktop
    ? (desktop.action ??
      (terminalViewport && desktopSystemPaste(event, configuration) ? "paste" : undefined) ??
      (desktop.systemCopy ? "copy" : undefined))
    : terminal
      ? matchWebAction(event, configuration)
      : ((terminalViewport ? matchWebAction(event, configuration, true) : undefined) ??
        matchWebWorkbenchAction(event, configuration));
  if (terminal && id && isTerminalEditShortcut(id)) {
    markEditingKey(event, id);
    forwardHostKey(event);
    return;
  }
  if (!id || !runShortcutTarget(id)) {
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
    ) {
      // Unavailable font-size shortcuts stay consumed at their bounds instead of reaching the PTY.
      if (
        desktop &&
        terminalViewport &&
        configuration.environment.platform === "macos" &&
        event.metaKey &&
        matchEffectiveShortcut(
          configuration.effective,
          configuration.environment,
          "terminal",
          shortcutPress(event),
          (id) => isTerminalViewShortcut(id) && id.startsWith("font-"),
        ) !== undefined
      ) {
        consumedKeys.set(identity, null);
        consume(event);
      } else forwardHostKey(event);
    }
    return;
  }
  consumedKeys.set(identity, id);
  if (
    desktop &&
    terminalViewport &&
    target &&
    id === "paste" &&
    nativePasteChord(event, configuration)
  )
    setNativePasteGesture({ target, identity });
  consume(event);
}

function runShortcutTarget(id: ShortcutId): boolean {
  return executeShortcut(id, undefined, "keyboard") !== "unavailable";
}

/** Start listening for shortcuts; returns a stop function (for tests). Call only once per page. */
export function startShortcuts(
  desktop: Pick<DesktopWorkbench, "shortcuts"> | undefined,
): () => void {
  setDesktopBindings(desktop !== undefined);
  refreshBindings();
  const stopPreferences = subscribeKeyboardPreferences(() => {
    refreshBindings();
  });
  let layout: ReadonlyMap<string, string> | undefined;
  const stopWebLayout = desktop
    ? undefined
    : subscribeKeyboardLayout(() => {
        const next = readKeyboardLayout();
        if (
          next === layout ||
          (next &&
            layout?.size === next.size &&
            Array.from(next).every(([code, key]) => layout?.get(code) === key))
        )
          return;
        resetOptionLayout();
        setKeyboardLayoutMap(next);
        layout = next;
        refreshBindings();
      });
  const native =
    desktop &&
    startDesktopShortcuts(desktop.shortcuts, {
      available: shortcutAvailableNow,
      workbenchCommands: activeActionTargets,
      terminalView: terminalCommandScope,
      isTerminalInput,
      isTerminalOutput,
      match: (press, scope, palette, viewportOnly) =>
        matchEffectiveShortcut(
          getConfiguration().effective,
          getConfiguration().environment,
          scope,
          press,
          (id) =>
            (!viewportOnly || isTerminalViewportCommand(id)) &&
            (!palette || isPaletteEntry(id)) &&
            (isTerminalEditShortcut(id) ? scope === "terminal" : shortcutAvailableNow(id)),
        ),
      passes: (press) =>
        explicitlyPassesShortcut(
          getConfiguration().effective,
          getConfiguration().environment,
          press,
        ) ||
        // Meta never goes to PTY by default; recognized font-size and scrollback combos still retain the raw key when unavailable.
        (getConfiguration().environment.platform === "macos" &&
          press.metaKey &&
          matchEffectiveShortcut(
            getConfiguration().effective,
            getConfiguration().environment,
            "terminal",
            press,
            isTerminalViewShortcut,
          ) !== undefined),
      labels: (id) => getConfiguration().labels(id),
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
        setKeyboardLayout(confirmed, next);
        layout = next;
        refreshBindings();
      },
    });
  const keydown = (event: KeyboardEvent) =>
    onKeyDown(event, native?.match, desktop?.shortcuts.zoom);
  window.addEventListener("keydown", keydown, true);
  window.addEventListener("keyup", onKeyUp, true);
  window.addEventListener("blur", resetConsumedKeys);
  window.addEventListener("focusin", scheduleBindingsWrapper);
  return () => {
    stopWebLayout?.();
    native?.stop();
    stopPreferences();
    resetKeyboardLayout();
    resetOptionLayout();
    setDesktopBindings(false);
    refreshBindings();
    window.removeEventListener("keydown", keydown, true);
    window.removeEventListener("keyup", onKeyUp, true);
    window.removeEventListener("blur", resetConsumedKeys);
    window.removeEventListener("focusin", scheduleBindingsWrapper);
    resetConsumedKeys();
  };
}

function scheduleBindingsWrapper() {
  scheduleBindings();
}

function confirmOptionLayoutKey(event: KeyboardEvent) {
  confirmOptionLayoutKeyFromMap(event, getRegistryKeyboardLayout());
}
