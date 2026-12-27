import {
  advanceQuickSwitch,
  itemRefKey,
  popScope,
  pushScope,
  QUICK_SWITCH_IDLE,
  resolvePaletteKey,
  serializeFavorites,
  serializePaletteMemory,
  SHORTCUT_COMMAND_COPY,
  stepQuickSwitch,
  type Favorites,
  type ItemRef,
  type PaletteMemory,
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
import type {
  LayoutShellSnapshot,
  PaletteWebResultItemVm,
  PaletteQuery,
  PaletteScopeInput,
  PaletteCommandEntry,
  PaletteTabEntry,
} from "sigo-native";

import { buildDesktopSettingsPaletteItems } from "../settings/settings-sections.ts";
import {
  desktopCommandTitle,
  desktopCommandUnavailableReason,
  type DesktopCommandContext,
} from "../shortcuts/desktop-command-routing.ts";
import { itemRefForPaletteRow, rowIdsForItemKeys } from "./palette-item-ref.ts";
import {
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
import {
  type PaletteListEntry,
  type PaletteQueryResultVm,
  type PaletteResultGroupVm,
  type PaletteResultRowVm,
} from "./palette-types.ts";

export {
  advanceQuickSwitch,
  currentTimestampMs,
  decodeInitialScope,
  encodeScopeStack,
  isItemFavorited,
  itemRefForPaletteRow,
  itemRefKey,
  loadPaletteFavorites,
  loadPaletteMemory,
  LOCAL_CORE_ID,
  LOCAL_ENVIRONMENT_ID,
  popScope,
  pushScope,
  QUICK_SWITCH_IDLE,
  recordPaletteVisit,
  resolvePaletteKey,
  serializeFavorites,
  serializePaletteMemory,
  stepQuickSwitch,
  togglePaletteFavorite,
  type Favorites,
  type ItemRef,
  type PaletteMemory,
  type QuickSwitchPhase,
  type Scope,
  type ScopeStack,
};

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

export function buildRustCommandInputs(
  context: DesktopCommandContext,
  effective: EffectiveShortcutBindings,
  signedIn: boolean,
): PaletteCommandEntry[] {
  const shortcuts = shortcutLabelsByAction(effective);
  const commands: PaletteCommandEntry[] = [];
  for (const action of DESKTOP_COMMAND_IDS) {
    const copy = SHORTCUT_COMMAND_COPY[action];
    const title = desktopCommandTitle(action, context);
    const binding = shortcuts.get(action)?.[0] ?? null;
    commands.push({
      id: `command:${action}`,
      kind: "command",
      title,
      subtitle: copy[1],
      searchTerms: [action, copy[2]],
      shortcut: binding,
      unavailableReason: desktopCommandUnavailableReason(action, context),
      targetId: action,
    });
  }
  for (const item of buildDesktopSettingsPaletteItems(signedIn)) {
    if (item.ref.kind !== "settings-page") continue;
    commands.push({
      id: `settings-page:${item.ref.pageId}`,
      kind: "settings-page",
      title: item.title,
      subtitle: item.subtitle ?? "Settings",
      searchTerms: [...(item.searchTerms ?? ["Settings"])],
      shortcut: null,
      unavailableReason: null,
      targetId: item.ref.pageId,
    });
  }
  return commands;
}

export function buildRustInsideTabs(
  layout: LayoutShellSnapshot | undefined,
  effective: EffectiveShortcutBindings,
  spaceId: string,
): PaletteTabEntry[] {
  if (!layout || layout.activeSpaceId !== spaceId) return [];
  const shortcuts = shortcutLabelsByAction(effective);
  return layout.tabs.map((tab, index) => {
    const action = index < 8 ? (`select-tab-${index + 1}` as DesktopCommandId) : "select-last-tab";
    const shortcut = shortcuts.get(action)?.[0] ?? (index < 9 ? `⌘${index + 1}` : null);
    const tabPanes = layout.panes.filter((pane) => tab.active && pane.visible);
    return {
      tabId: tab.id,
      name: tab.name,
      shortcut,
      available: tab.available,
      panes: tabPanes.map((pane) => ({
        terminalId: pane.terminalId,
        paneId: pane.paneId,
        title: pane.title || "Terminal",
        subtitle: pane.agentState === "Needs you" ? "Waiting for reply" : pane.controlState,
        agentState: pane.agentState || null,
        programKey: null,
        isAgent: Boolean(pane.agentState),
      })),
    };
  });
}

function encodeRustScopeStack(stack: ScopeStack): PaletteScopeInput[] {
  return stack.map((scope) => {
    if (scope.kind === "items") {
      return { kind: scope.itemKind === "space" ? "spaces" : "commands" };
    }
    const spaceId = scope.container.kind === "space" ? scope.container.spaceId : "";
    return { kind: "insideSpace", spaceId };
  });
}

export function buildPaletteQueryRequest(params: {
  readonly query: string;
  readonly stack: ScopeStack;
  readonly actionsOpen: boolean;
  readonly quickSwitchPhase: QuickSwitchPhase;
  readonly selectedId: string;
  readonly context: DesktopCommandContext;
  readonly effective: EffectiveShortcutBindings;
  readonly memory: PaletteMemory;
  readonly favorites: Favorites;
  /** The pages the Web surface listed last. */
  readonly webResults: readonly PaletteWebResultItemVm[];
  /** Rows of what the person looks at now. */
  readonly currentIds: readonly string[];
  /** The one computer to search, or `null` for all of them. */
  readonly rangeEnvironmentId: string | null;
  readonly signedIn: boolean;
}): PaletteQuery {
  const { layout } = params.context;
  const topScope = params.stack.at(-1);
  const insideSpaceId =
    topScope?.kind === "inside" && topScope.container.kind === "space"
      ? topScope.container.spaceId
      : "";
  const recentIds = rowIdsForItemKeys(
    params.memory.visits.toSorted((a, b) => b.visitedAt - a.visitedAt).map((v) => v.itemId),
    params.webResults,
  );
  const favoriteIds = rowIdsForItemKeys(
    params.favorites.items.map((f) => f.itemId),
    params.webResults,
  );

  return {
    query: params.query,
    scopeStack: encodeRustScopeStack(params.stack),
    activeSpaceId: layout?.activeSpaceId || null,
    activeEnvironmentId: layout?.environmentId || null,
    activeCoreId: layout?.coreId || null,
    rangeEnvironmentId: params.rangeEnvironmentId,
    quickSwitchPhase: params.quickSwitchPhase,
    actionsOpen: params.actionsOpen,
    selectedId: params.selectedId || null,
    recentIds: [...recentIds],
    currentIds: [...params.currentIds],
    favoriteIds: [...favoriteIds],
    commands: buildRustCommandInputs(params.context, params.effective, params.signedIn),
    insideTabs: insideSpaceId ? buildRustInsideTabs(layout, params.effective, insideSpaceId) : [],
  };
}

export function flattenPaletteGroups(
  groups: readonly PaletteResultGroupVm[],
): readonly PaletteListEntry[] {
  const entries: PaletteListEntry[] = [];
  for (const group of groups) {
    entries.push({ kind: "group", key: `group:${group.id}`, label: group.label });
    for (const row of group.rows) {
      entries.push({ kind: "row", key: `row:${row.id}`, row });
    }
  }
  return entries;
}

export function flatRowsFromProjection(
  projection: PaletteQueryResultVm,
): readonly PaletteResultRowVm[] {
  const rows: PaletteResultRowVm[] = [];
  for (const group of projection.groups) {
    for (const row of group.rows) rows.push(row);
  }
  return rows;
}
