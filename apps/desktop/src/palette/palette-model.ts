// Pure Command palette projection built directly on `@sigo/commands` and `@sigo/keymap`
// (ADR-0065, ADR-0087, DeskPalette.dc.html, DP-104..106, DP-116).
import {
  advanceQuickSwitch,
  currentScope,
  escapeHint,
  itemRefKey,
  itemsInScope,
  orderSpacesScope,
  paletteHome,
  paletteSections,
  popScope,
  pushScope,
  QUICK_SWITCH_IDLE,
  rankPaletteItems,
  resolvePaletteKey,
  scopeLabel,
  scopePlaceholder,
  serializeFavorites,
  serializePaletteMemory,
  SHORTCUT_COMMAND_COPY,
  sidebarCommandTitle,
  spacesScopePreselected,
  stepQuickSwitch,
  type Favorites,
  type ItemAction,
  type ItemRef,
  type PaletteItem,
  type PaletteKeyAction,
  type PaletteKeyPress,
  type PaletteMemory,
  type PaletteResult,
  type PaletteSection,
  type QuickSwitchPhase,
  type Scope,
  type ScopeStack,
} from "@sigo/commands";
import {
  DESKTOP_COMMAND_IDS,
  shortcutTriggerLabel,
  type DesktopCommandId,
  type EffectiveShortcutBindings,
  type ShortcutId,
} from "@sigo/keymap";
import type { LayoutShellSnapshot } from "sigo-native";

import { buildDesktopSettingsPaletteItems } from "../settings/settings-sections.ts";
import {
  actionsForPaletteItem,
  allowAllOwners,
  currentTimestampMs,
  decodeInitialScope,
  encodeScopeStack,
  isItemFavorited,
  loadPaletteFavorites,
  loadPaletteMemory,
  LOCAL_CORE_ID,
  LOCAL_ENVIRONMENT_ID,
  recordPaletteVisit,
  togglePaletteFavorite,
} from "./palette-registry.ts";

export {
  actionsForPaletteItem,
  advanceQuickSwitch,
  currentScope,
  currentTimestampMs,
  decodeInitialScope,
  encodeScopeStack,
  escapeHint,
  isItemFavorited,
  itemRefKey,
  loadPaletteFavorites,
  loadPaletteMemory,
  popScope,
  pushScope,
  QUICK_SWITCH_IDLE,
  recordPaletteVisit,
  resolvePaletteKey,
  scopeLabel,
  scopePlaceholder,
  serializeFavorites,
  serializePaletteMemory,
  stepQuickSwitch,
  togglePaletteFavorite,
  type Favorites,
  type ItemAction,
  type PaletteItem,
  type PaletteKeyAction,
  type PaletteKeyPress,
  type PaletteMemory,
  type PaletteResult,
  type QuickSwitchPhase,
  type Scope,
  type ScopeStack,
};

export interface PaletteDisplayGroup {
  readonly label: string;
  readonly rows: readonly PaletteResult[];
  readonly shortcutLabel?: string;
}

export interface PaletteProjection {
  readonly placeholder: string;
  readonly chips: readonly {
    readonly key: string;
    readonly label: string;
    readonly aria: string;
  }[];
  readonly groups: readonly PaletteDisplayGroup[];
  readonly flatRows: readonly PaletteResult[];
  readonly defaultSelectedId: string;
  readonly hintsLeft: readonly string[];
  readonly hintsRight: readonly string[];
}

function shortcutLabelsByAction(
  effective: EffectiveShortcutBindings,
): ReadonlyMap<ShortcutId, readonly string[]> {
  const map = new Map<ShortcutId, string[]>();
  for (const binding of effective.bindings) {
    const label = shortcutTriggerLabel(binding.trigger, true);
    const list = map.get(binding.action) ?? [];
    if (!list.includes(label)) list.push(label);
    map.set(binding.action, list);
  }
  return map;
}

/**
 * Collects live Spaces, Terminals, and Commands into `@sigo/commands` `PaletteItem`s.
 */
export function buildPaletteItems(
  layout: LayoutShellSnapshot | undefined,
  effective: EffectiveShortcutBindings,
): readonly PaletteItem[] {
  const items: PaletteItem[] = [];
  const shortcuts = shortcutLabelsByAction(effective);
  const coreId = layout?.coreId || LOCAL_CORE_ID;

  for (const space of layout?.spaces ?? []) {
    const ref: ItemRef = {
      kind: "space",
      environmentId: LOCAL_ENVIRONMENT_ID,
      coreId,
      spaceId: space.id,
    };
    items.push({
      ref,
      title: space.name,
      subtitle: space.folder || "This computer",
      searchTerms: [space.id, space.folder].filter(Boolean),
      primaryCommand: "space.open",
      alternateCommand: "space.open-new-window",
      enterable: true,
    });
  }

  for (const pane of layout?.panes ?? []) {
    const ref: ItemRef = {
      kind: "terminal",
      environmentId: LOCAL_ENVIRONMENT_ID,
      coreId,
      address: pane.terminalId,
    };
    const agentState =
      pane.agentState === "Needs you" ||
      pane.agentState === "In progress" ||
      pane.agentState === "Done" ||
      pane.agentState === "Idle" ||
      pane.agentState === "Error"
        ? pane.agentState
        : undefined;
    items.push({
      ref,
      title: pane.title || pane.terminalId,
      subtitle: pane.controlState,
      searchTerms: [pane.terminalId, pane.paneId],
      primaryCommand: "terminal.open",
      enterable: false,
      ...(agentState ? { accessories: { agentState } } : {}),
    });
  }

  for (const action of DESKTOP_COMMAND_IDS) {
    const copy = SHORTCUT_COMMAND_COPY[action];
    const title =
      action === "toggle-sidebar"
        ? sidebarCommandTitle(layout?.sidebarCollapsed ?? false)
        : copy[0];
    const bindingLabels = shortcuts.get(action);
    const ref: ItemRef = { kind: "command", commandId: action };
    items.push({
      ref,
      title,
      subtitle: copy[1],
      searchTerms: [action, copy[2]],
      primaryCommand: "command.run",
      enterable: false,
      accessories: {
        shortcut: bindingLabels && bindingLabels.length > 0 ? bindingLabels : ["Unbound"],
      },
    });
  }

  for (const settingsItem of buildDesktopSettingsPaletteItems(true)) {
    items.push(settingsItem);
  }

  return items;
}

/**
 * Builds the `Tab 1 · main` / `Tab 2 · web` sections when drilling inside a Space (`Tab`, DP-104),
 * attaching the effective `Select tab` shortcuts (`⌘1`, `⌘2`, ...) to each tab's first row.
 */
export function buildInsideSpaceSections(
  layout: LayoutShellSnapshot | undefined,
  effective: EffectiveShortcutBindings,
  spaceId: string,
): readonly PaletteSection[] {
  if (!layout || layout.activeSpaceId !== spaceId) return [];
  const shortcuts = shortcutLabelsByAction(effective);
  const coreId = layout.coreId || LOCAL_CORE_ID;
  const sections: PaletteSection[] = [];

  for (let index = 0; index < layout.tabs.length; index += 1) {
    const tab = layout.tabs[index]!;
    const selectAction =
      index < 8 ? (`select-tab-${index + 1}` as DesktopCommandId) : "select-last-tab";
    const tabShortcut = shortcuts.get(selectAction);
    const tabPanes = layout.panes.filter((pane) => tab.active && pane.visible);
    const sectionItems: PaletteItem[] = [];

    if (tabPanes.length > 0) {
      for (let paneIndex = 0; paneIndex < tabPanes.length; paneIndex += 1) {
        const pane = tabPanes[paneIndex]!;
        const item: PaletteItem = {
          ref: {
            kind: "terminal",
            environmentId: LOCAL_ENVIRONMENT_ID,
            coreId,
            address: pane.terminalId,
          },
          title: pane.title || pane.terminalId,
          subtitle: pane.controlState,
          searchTerms: [pane.terminalId, tab.name],
          primaryCommand: "terminal.open",
          enterable: false,
          ...(tabShortcut && paneIndex === 0 ? { accessories: { shortcut: tabShortcut } } : {}),
        };
        sectionItems.push(item);
      }
    } else {
      sectionItems.push({
        ref: {
          kind: "terminal",
          environmentId: LOCAL_ENVIRONMENT_ID,
          coreId,
          address: tab.id,
        },
        title: tab.name,
        subtitle: `${tab.paneCount} pane${tab.paneCount === 1 ? "" : "s"}`,
        searchTerms: [tab.id, tab.name],
        primaryCommand: "terminal.open",
        enterable: false,
        accessories: {
          ...(tabShortcut ? { shortcut: tabShortcut } : {}),
          ...(!tab.available ? { unavailable: "Unavailable tab" } : {}),
        },
      });
    }

    sections.push({
      label: `Tab ${index + 1} · ${tab.name}`,
      items: sectionItems,
      ...(tabShortcut ? { shortcut: tabShortcut } : {}),
    });
  }

  return sections;
}

function containerTitleForScope(
  scope: Scope | undefined,
  layout: LayoutShellSnapshot | undefined,
): string {
  if (scope?.kind !== "inside" || scope.container.kind !== "space") return "";
  const spaceId = scope.container.spaceId;
  return layout?.spaces.find((s) => s.id === spaceId)?.name ?? spaceId;
}

export function projectPalette(params: {
  readonly query: string;
  readonly stack: ScopeStack;
  readonly actionsOpen: boolean;
  readonly quickSwitchPhase: QuickSwitchPhase;
  readonly layout: LayoutShellSnapshot | undefined;
  readonly effective: EffectiveShortcutBindings;
  readonly memory: PaletteMemory;
  readonly favorites: Favorites;
  readonly now?: number;
}): PaletteProjection {
  const { query, stack, actionsOpen, quickSwitchPhase, layout, effective, memory, favorites } =
    params;
  const now = params.now ?? currentTimestampMs();
  const scope = currentScope(stack);
  const allItems = buildPaletteItems(layout, effective);
  const coreId = layout?.coreId || LOCAL_CORE_ID;
  const currentSpaceRef = layout?.activeSpaceId
    ? itemRefKey({
        kind: "space",
        environmentId: LOCAL_ENVIRONMENT_ID,
        coreId,
        spaceId: layout.activeSpaceId,
      })
    : undefined;

  const chips = stack.map((entry) => {
    const title = containerTitleForScope(entry, layout);
    const label = scopeLabel(entry, title);
    const aria = entry.kind === "inside" ? `Leave ${label}` : `Remove ${label} scope`;
    return { key: `${entry.kind}:${label}`, label, aria };
  });

  const placeholder = scope
    ? scopePlaceholder(scope, containerTitleForScope(scope, layout))
    : "Search or run a command";

  let groups: PaletteDisplayGroup[] = [];
  let defaultSelectedId = "";

  if (scope?.kind === "inside" && scope.container.kind === "space") {
    const sections = buildInsideSpaceSections(layout, effective, scope.container.spaceId);
    const grouped = paletteSections(sections, {
      query,
      memory,
      now,
      isOwnerAuthorized: allowAllOwners,
    });
    groups = [];
    for (const group of grouped) {
      const firstShortcut = group.shortcut?.[0];
      groups.push(
        firstShortcut
          ? { label: group.label, rows: group.results, shortcutLabel: firstShortcut }
          : { label: group.label, rows: group.results },
      );
    }
    defaultSelectedId = groups[0]?.rows[0]?.id ?? "";
  } else if (scope?.kind === "items" && scope.itemKind === "space") {
    const scoped = itemsInScope(allItems, scope);
    const ranked = rankPaletteItems(scoped, {
      query,
      memory,
      now,
      isOwnerAuthorized: allowAllOwners,
    });
    const ordered = orderSpacesScope(ranked, {
      query,
      memory,
      current: currentSpaceRef,
      isOwnerAuthorized: allowAllOwners,
    });
    groups = ordered.length > 0 ? [{ label: "Spaces", rows: ordered }] : [];
    defaultSelectedId = spacesScopePreselected(ordered) ?? ordered[0]?.id ?? "";
  } else if (scope?.kind === "items") {
    const scoped = itemsInScope(allItems, scope);
    const ranked = rankPaletteItems(scoped, {
      query,
      memory,
      now,
      isOwnerAuthorized: allowAllOwners,
    });
    const label = scopeLabel(scope);
    groups = ranked.length > 0 ? [{ label, rows: ranked }] : [];
    defaultSelectedId = ranked[0]?.id ?? "";
  } else if (query.trim() === "") {
    const home = paletteHome(allItems, {
      memory,
      favorites,
      current: currentSpaceRef,
      isOwnerAuthorized: allowAllOwners,
    });
    groups = home.groups.map((g) => ({ label: g.label, rows: g.results }));
    if (groups.length === 0) {
      const fallback = rankPaletteItems(allItems, {
        query: "",
        memory,
        now,
        isOwnerAuthorized: allowAllOwners,
      }).slice(0, 8);
      if (fallback.length > 0) {
        groups = [{ label: "Results", rows: fallback }];
      }
    }
    defaultSelectedId = home.preselected ?? groups[0]?.rows[0]?.id ?? "";
  } else {
    const ranked = rankPaletteItems(allItems, {
      query,
      memory,
      now,
      isOwnerAuthorized: allowAllOwners,
    });
    groups = ranked.length > 0 ? [{ label: "Results", rows: ranked }] : [];
    defaultSelectedId = ranked[0]?.id ?? "";
  }

  const flatRows = groups.flatMap((g) => g.rows);
  const switching = quickSwitchPhase === "switching";
  const hintsLeft = switching
    ? ["⌘P Next", "Release ⌘ Open"]
    : actionsOpen
      ? ["↑↓ Select", "↵ Choose"]
      : scope?.kind === "items" && scope.itemKind === "command"
        ? ["↑↓ Select", "↵ Run"]
        : ["↑↓ Select", "↵ Open", "⌘K Actions"];
  const hintsRight = [switching ? "esc Cancel" : escapeHint({ query, stack, actionsOpen })];

  return {
    placeholder,
    chips,
    groups,
    flatRows,
    defaultSelectedId,
    hintsLeft,
    hintsRight,
  };
}
