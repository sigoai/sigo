import type { RightPanelSurface } from "@sigo/commands";
import type { ShortcutId } from "@sigo/keymap";
import { useStore } from "@sigo/state/react";
import { use, useLayoutEffect, useEffectEvent, type RefObject } from "react";

import type { ShortcutConfiguration } from "./shortcut-configuration.ts";
import {
  register,
  registerTerminalCommand,
  standaloneTargets,
  configurations,
  type RegisteredShortcut,
} from "./shortcut-registry.ts";
import { WindowSceneRole } from "./window-scene.ts";
import { useOptionalWorkbenchStores } from "./workbench-stores.tsx";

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
  const stores = useOptionalWorkbenchStores();
  const run = useEffectEvent(handler);
  const role = use(WindowSceneRole);
  const checkAvailability = useEffectEvent(() => availableNow?.() ?? available);
  const checksAvailability = availableNow !== undefined;
  const rightPanelSurface = rightPanel?.surface;
  const rightPanelOpen = rightPanel?.open;
  useLayoutEffect(() => {
    if (!registered || role !== "active") return;
    const handler = {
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
    if (!viewport) return register(id, handler, stores);
    if (viewport.current) return registerTerminalCommand(viewport.current, id, handler, stores);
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
    stores,
  ]);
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
