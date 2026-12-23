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
  shortcutTriggerLabel,
  type DesktopCommandId,
  type EffectiveShortcutBindings,
  type ShortcutId,
} from "@sigo/keymap";
import type { LayoutShellSnapshot } from "sigo-native";

import { buildDesktopSettingsPaletteItems } from "../settings/settings-sections.ts";
import {
  desktopCommandTitle,
  desktopCommandUnavailableReason,
  NATIVE_DESKTOP_COMMAND_IDS,
} from "../shortcuts/desktop-command-routing.ts";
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
  paletteQueryResultSchema,
  type PaletteActionRowVm,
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
  itemRefKey,
  loadPaletteFavorites,
  loadPaletteMemory,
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

interface RustCommandInput {
  readonly id: string;
  readonly kind: "command" | "settings-page";
  readonly title: string;
  readonly subtitle: string;
  readonly searchTerms: readonly string[];
  readonly shortcut: string | null;
  /** What the row needs before it can run; `null` when it can. */
  readonly unavailableReason: string | null;
  readonly targetId: string;
}

interface RustInsideTabInput {
  readonly tabId: string;
  readonly name: string;
  readonly shortcut: string | null;
  readonly available: boolean;
  readonly panes: readonly {
    readonly terminalId: string;
    readonly paneId: string | null;
    readonly title: string;
    readonly subtitle: string;
    readonly agentState: string | null;
    readonly programKey: string | null;
    readonly isAgent: boolean;
  }[];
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

export function buildRustCommandInputs(
  layout: LayoutShellSnapshot | undefined,
  effective: EffectiveShortcutBindings,
  signedIn: boolean,
  sidebarCollapsed: boolean,
  explainerReady = false,
): readonly RustCommandInput[] {
  const shortcuts = shortcutLabelsByAction(effective);
  const commands: RustCommandInput[] = [];
  for (const action of NATIVE_DESKTOP_COMMAND_IDS) {
    const copy = SHORTCUT_COMMAND_COPY[action];
    const title = desktopCommandTitle(action, sidebarCollapsed);
    const binding = shortcuts.get(action)?.[0] ?? null;
    commands.push({
      id: `command:${action}`,
      kind: "command",
      title,
      subtitle: copy[1],
      searchTerms: [action, copy[2]],
      shortcut: binding,
      unavailableReason: desktopCommandUnavailableReason(action, layout, explainerReady),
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
      searchTerms: item.searchTerms ?? ["Settings"],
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
): readonly RustInsideTabInput[] {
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

function encodeRustScopeStack(stack: ScopeStack): readonly Record<string, string>[] {
  return stack.map((scope) => {
    if (scope.kind === "items") {
      return { kind: scope.itemKind === "space" ? "spaces" : "commands" };
    }
    const spaceId = scope.container.kind === "space" ? scope.container.spaceId : "";
    return { kind: "insideSpace", spaceId };
  });
}

export function buildPaletteQueryRequestJson(params: {
  readonly query: string;
  readonly stack: ScopeStack;
  readonly actionsOpen: boolean;
  readonly quickSwitchPhase: QuickSwitchPhase;
  readonly selectedId: string;
  readonly layout: LayoutShellSnapshot | undefined;
  readonly effective: EffectiveShortcutBindings;
  readonly memory: PaletteMemory;
  readonly favorites: Favorites;
  readonly signedIn: boolean;
  readonly sidebarCollapsed: boolean;
  readonly explainerReady: boolean;
}): string {
  const topScope = params.stack.at(-1);
  const insideSpaceId =
    topScope?.kind === "inside" && topScope.container.kind === "space"
      ? topScope.container.spaceId
      : "";
  const recentIds = [...params.memory.visits]
    .toSorted((a, b) => b.visitedAt - a.visitedAt)
    .map((v) => v.itemId);
  const favoriteIds = params.favorites.items.map((f) => f.itemId);

  return JSON.stringify({
    query: params.query,
    scopeStack: encodeRustScopeStack(params.stack),
    activeSpaceId: params.layout?.activeSpaceId || null,
    activeEnvironmentId: LOCAL_ENVIRONMENT_ID,
    quickSwitchPhase: params.quickSwitchPhase,
    actionsOpen: params.actionsOpen,
    selectedId: params.selectedId || null,
    recentIds,
    favoriteIds,
    commands: buildRustCommandInputs(
      params.layout,
      params.effective,
      params.signedIn,
      params.sidebarCollapsed,
      params.explainerReady,
    ),
    insideTabs: insideSpaceId
      ? buildRustInsideTabs(params.layout, params.effective, insideSpaceId)
      : [],
  });
}

export function parsePaletteQueryResult(rawJson: string): PaletteQueryResultVm | null {
  try {
    const parsed: unknown = JSON.parse(rawJson);
    const checked = paletteQueryResultSchema.safeParse(parsed);
    return checked.success ? checked.data : null;
  } catch {
    return null;
  }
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

export function itemRefForPaletteRow(
  row: PaletteResultRowVm,
  coreId = LOCAL_CORE_ID,
): ItemRef | null {
  switch (row.itemKind) {
    case "space":
      return {
        kind: "space",
        environmentId: row.environmentId || LOCAL_ENVIRONMENT_ID,
        coreId,
        spaceId: row.targetId,
      };
    case "terminal":
    case "inbox":
      if (row.inboxTarget?.kind === "botTask") return null;
      return {
        kind: "terminal",
        environmentId: row.environmentId || LOCAL_ENVIRONMENT_ID,
        coreId,
        address: row.targetId,
      };
    case "command":
      return { kind: "command", commandId: row.targetId };
    case "settings-page":
      return { kind: "settings-page", pageId: row.targetId };
    default:
      return null;
  }
}

/**
 * Returns the contextual Actions list for the selected palette row (`DeskPalette.dc.html` `actions`).
 */
export function actionsForPaletteRow(
  row: PaletteResultRowVm | undefined,
  favorites: Favorites,
): readonly PaletteActionRowVm[] {
  if (!row) return [];
  const ref = itemRefForPaletteRow(row);
  const favorited = ref ? isItemFavorited(favorites, ref) : false;
  const favLabel = favorited ? "Remove from Favorites" : "Add to Favorites";

  if (row.itemKind === "space") {
    return [
      { id: "space.open", title: "Open", kbd: "↵" },
      { id: "space.open-new-window", title: "Open in new window", kbd: "⌘↵" },
      { id: "space.new-tab", title: "New terminal here", kbd: "⌘T" },
      { id: "space.rename", title: "Rename", kbd: "⌘R" },
      { id: "space.copy-path", title: "Copy path", kbd: "⇧⌘C" },
      { id: "space.favorite", title: favLabel, kbd: "⇧⌘F" },
      { id: "space.close", title: "Close Space", destructive: true },
    ];
  }
  if (
    row.itemKind === "terminal" ||
    (row.itemKind === "inbox" && row.inboxTarget?.kind !== "botTask")
  ) {
    return [
      { id: "terminal.open", title: "Open", kbd: "↵" },
      { id: "terminal.open-right", title: "Open in right pane", kbd: "⌘↵" },
      { id: "terminal.rename", title: "Rename", kbd: "⌘R" },
      { id: "terminal.copy-id", title: "Copy terminal ID", kbd: "⌘." },
      { id: "terminal.favorite", title: favLabel, kbd: "⇧⌘F" },
      { id: "terminal.close", title: "Close pane (keep running)", kbd: "⌘W" },
    ];
  }
  if (row.itemKind === "command") {
    return [
      { id: "command.run", title: "Run command", kbd: "↵" },
      { id: "command.favorite", title: favLabel, kbd: "⇧⌘F" },
    ];
  }
  return [
    { id: "item.open", title: "Open", kbd: "↵" },
    ...(ref ? [{ id: "item.favorite", title: favLabel, kbd: "⇧⌘F" }] : []),
  ];
}

export function filterPaletteActions(
  actions: readonly PaletteActionRowVm[],
  query: string,
): readonly PaletteActionRowVm[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return actions;
  return actions.filter((action) => action.title.toLowerCase().includes(needle));
}
