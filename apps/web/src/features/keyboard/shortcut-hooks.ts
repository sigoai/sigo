import type { RightPanelSurface } from "@sigo/commands";
import type { ShortcutId } from "@sigo/keymap";
import { useStore } from "@sigo/state/react";
import { use, useLayoutEffect, useEffectEvent, type RefObject } from "react";

import { WindowSceneRole } from "../shell/scene-role.ts";
import type { ShortcutConfiguration } from "./shortcut-configuration.ts";
import {
  configurations,
  register,
  registerTerminalCommand,
  standaloneTargets,
  useOptionalShortcutScope,
  type RegisteredShortcut,
} from "./shortcut-registry.ts";

// React bindings for the shortcut registry: one registration per mounted action, and snapshot reads for
// target lists and primary key hints.

/** Only the single currently available target executes the action. */
export function useShortcut(
  id: ShortcutId,
  handler: (source?: "keyboard") => void | false,
  {
    available = true,
    availableNow,
    registered = true,
    sidebarCollapsed = false,
    rightPanel,
    target,
    targetLabel,
    unavailableReason,
    viewport,
  }: {
    available?: boolean;
    availableNow?: () => boolean;
    registered?: boolean;
    sidebarCollapsed?: boolean;
    rightPanel?: { readonly surface: RightPanelSurface; readonly open: boolean } | undefined;
    target?: string;
    targetLabel?: string;
    unavailableReason?: string;
    viewport?: RefObject<HTMLElement | null> | undefined;
  } = {},
): void {
  const scope = useOptionalShortcutScope();
  const run = useEffectEvent(handler);
  const role = use(WindowSceneRole);
  const checkAvailability = useEffectEvent(() => availableNow?.() ?? available);
  const checksAvailability = availableNow !== undefined;
  const rightPanelSurface = rightPanel?.surface;
  const rightPanelOpen = rightPanel?.open;
  useLayoutEffect(() => {
    if (!registered || role !== "active") return;
    const registeredHandler = {
      run: (source?: "keyboard") => run(source),
      available,
      availableNow: checksAvailability ? () => checkAvailability() : undefined,
      sidebarCollapsed,
      ...(rightPanelSurface !== undefined && {
        rightPanel: { surface: rightPanelSurface, open: Boolean(rightPanelOpen) },
      }),
      target,
      targetLabel,
      unavailableReason,
    };
    if (!viewport) return register(id, registeredHandler, scope);
    if (viewport.current)
      return registerTerminalCommand(viewport.current, id, registeredHandler, scope);
  }, [
    id,
    available,
    checksAvailability,
    registered,
    role,
    sidebarCollapsed,
    rightPanelSurface,
    rightPanelOpen,
    target,
    targetLabel,
    unavailableReason,
    viewport,
    scope,
  ]);
}

export function useShortcutTargets() {
  const scope = useOptionalShortcutScope();
  const scoped = useStore<
    { shortcutTargets?: ReadonlyMap<ShortcutId, RegisteredShortcut> | undefined },
    ReadonlyMap<ShortcutId, RegisteredShortcut> | undefined
  >(scope?.chromeStore ?? emptyChromeStore, ({ shortcutTargets }) => shortcutTargets);
  const standalone = useStore(standaloneTargets, (targets) => targets);
  return scoped ?? standalone;
}

const emptyChromeStore = {
  getState: () => ({ shortcutTargets: undefined }),
  getInitialState: () => ({ shortcutTargets: undefined }),
  subscribe: () => () => undefined,
};

export function useShortcutConfiguration() {
  return useStore(configurations, (configuration) => configuration);
}

/** Compute the primary hint once per configuration: many components subscribe, so snapshot reads avoid re-filtering bindings. */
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
 * Menus and toolbars share the same effective primary binding; the overview also shows aliases.
 */
export function useShortcutHint(id: ShortcutId, _desktop?: boolean): string {
  return useStore(configurations, (configuration) => readShortcutHint(configuration, id));
}
