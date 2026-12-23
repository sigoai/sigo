import { Clipboard } from "nsh";
import {
  type LayoutShellSnapshot,
  SigoLayout,
  SigoShortcuts,
  type SidebarSpacesSliceVm,
} from "sigo-native";

import { openInFinder } from "../files/local-file-actions.ts";
import type { SpaceRef } from "../shell/space-ref.ts";
import { requestTargetedCommand } from "../shortcuts/command-handlers.ts";
import { nativeSidebarActions } from "../sidebar/sidebar-actions.ts";
import { spaceKey } from "../sidebar/sidebar-row.ts";
import { resolveSpacePath } from "../sidebar/space-path.ts";
import { isGitCheckoutSpace, listedParentKey } from "../sidebar/spaces-model.ts";
import { toast } from "../ui/index.ts";
import { copyTerminalId } from "../workbench/copy-terminal-id.ts";
import { openWorktreePicker } from "../workbench/worktree/open-worktree-picker.ts";
import { executePaletteRowActivation } from "./palette-actions.ts";
import {
  isItemFavorited,
  itemRefForPaletteRow,
  LOCAL_CORE_ID,
  LOCAL_ENVIRONMENT_ID,
  serializeFavorites,
  togglePaletteFavorite,
  type Favorites,
} from "./palette-model.ts";
import type { PaletteActionId, PaletteActionRowVm, PaletteResultRowVm } from "./palette-types.ts";

/** Only what the sidebar and the menus also hold can be a Favorite, not the pages of the Web. */
const FAVORITE_KINDS: ReadonlySet<string> = new Set([
  "space",
  "terminal",
  "inbox",
  "command",
  "settings-page",
]);

function spaceOfRow(row: PaletteResultRowVm, spaces: SidebarSpacesSliceVm | undefined) {
  const computer = spaces?.computers.find((group) => group.environmentId === row.environmentId);
  const space = computer?.spaces.find(
    (entry) => entry.spaceId === row.targetId && entry.coreId === row.coreId,
  );
  return computer && space ? { computer, space } : null;
}

/** The pane of the layout in front that shows the row's terminal, or `null` when none does. */
function paneOfRow(row: PaletteResultRowVm, spaces: SidebarSpacesSliceVm | undefined) {
  const inFront =
    row.coreId === null
      ? row.environmentId === LOCAL_ENVIRONMENT_ID ||
        row.environmentId === spaces?.activeEnvironmentId
      : row.environmentId === spaces?.activeEnvironmentId && row.coreId === spaces.activeCoreId;
  return inFront ? row.paneId : null;
}

function spaceActions(
  row: PaletteResultRowVm,
  spaces: SidebarSpacesSliceVm | undefined,
): readonly PaletteActionRowVm[] {
  const target = spaceOfRow(row, spaces);
  const actions: PaletteActionRowVm[] = [
    { id: "space.open", title: "Open", kbd: "↵" },
    { id: "space.new-tab", title: "New terminal here" },
  ];
  if (!target) return actions;
  const { computer, space } = target;
  const path = resolveSpacePath(space);
  // The sidebar renames a Space in its row. A worktree listed under its parent has none.
  const online = computer.online && space.online;
  if (online && listedParentKey(space, computer.spaces) === null) {
    actions.push({ id: "space.rename", title: "Rename" });
  }
  if (path && computer.isSelf && !space.isRemoteMachine) {
    actions.push({ id: "space.open-in-finder", title: "Open in Finder" });
  }
  if (path) actions.push({ id: "space.copy-path", title: "Copy path" });
  if (online && !space.isRemoteMachine && isGitCheckoutSpace(space)) {
    actions.push(
      { id: "space.new-worktree", title: "New worktree…" },
      { id: "space.open-worktree", title: "Open worktree…" },
    );
  }
  return actions;
}

function terminalActions(
  row: PaletteResultRowVm,
  spaces: SidebarSpacesSliceVm | undefined,
): readonly PaletteActionRowVm[] {
  const placed = paneOfRow(row, spaces) !== null;
  const usable = !row.disabled;
  return [
    ...(usable
      ? ([
          { id: "terminal.open", title: "Open", kbd: "↵" },
          { id: "terminal.open-right", title: "Open in right pane" },
        ] as const)
      : []),
    ...(usable && placed ? [{ id: "terminal.rename", title: "Rename" } as const] : []),
    { id: "terminal.copy-id", title: "Copy terminal ID" },
    ...(usable && placed
      ? [{ id: "terminal.close", title: "Close pane (keep running)" } as const]
      : []),
  ];
}

/**
 * What the Actions list offers for a row (`DeskPalette.dc.html` `actions`). It names only what
 * `executePaletteItemAction` does for that row now.
 */
export function actionsForPaletteRow(
  row: PaletteResultRowVm | undefined,
  favorites: Favorites,
  spaces?: SidebarSpacesSliceVm,
  coreId?: string,
): readonly PaletteActionRowVm[] {
  if (!row) return [];
  const ref = FAVORITE_KINDS.has(row.itemKind)
    ? itemRefForPaletteRow(row, coreId || LOCAL_CORE_ID)
    : null;
  const favorite: readonly PaletteActionRowVm[] = ref
    ? [
        {
          id: "item.favorite",
          title: isItemFavorited(favorites, ref) ? "Remove from Favorites" : "Add to Favorites",
        },
      ]
    : [];
  if (row.itemKind === "space") return [...spaceActions(row, spaces), ...favorite];
  if (
    row.itemKind === "terminal" ||
    (row.itemKind === "inbox" && row.inboxTarget?.kind !== "botTask")
  ) {
    return [...terminalActions(row, spaces), ...favorite];
  }
  if (row.disabled) return favorite;
  return [
    row.itemKind === "command"
      ? { id: "command.run", title: "Run command", kbd: "↵" }
      : { id: "item.open", title: "Open", kbd: "↵" },
    ...favorite,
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

export interface PaletteItemActionParams {
  readonly action: PaletteActionRowVm;
  readonly row: PaletteResultRowVm;
  readonly layout: LayoutShellSnapshot | undefined;
  readonly spaces: SidebarSpacesSliceVm | undefined;
  readonly favorites: Favorites;
  readonly onReset: () => void;
  readonly onCloseActions: () => void;
  /** Closes the palette and gives the keyboard back to the pane that had it. */
  readonly onDismiss: () => void;
}

function openRow(params: PaletteItemActionParams, alternate = false): void {
  const { row, layout, onReset } = params;
  executePaletteRowActivation({ row, alternate, layout, onReset });
}

function closePalette({ onReset }: PaletteItemActionParams): void {
  onReset();
  void SigoShortcuts.closePalette();
}

function failed(title: string) {
  return () => {
    toast({ title, tone: "danger" });
  };
}

function pathOfRow({ row, spaces }: PaletteItemActionParams): string | null {
  const target = spaceOfRow(row, spaces);
  return target && resolveSpacePath(target.space);
}

function renameTerminal(params: PaletteItemActionParams): void {
  const { row, spaces } = params;
  const paneId = paneOfRow(row, spaces);
  const couldNot = failed("Could not go to this terminal. Open it, then rename it.");
  closePalette(params);
  if (!paneId) return;
  const intent = { type: "focusTerminal", terminalId: row.targetId };
  void SigoLayout.dispatch(JSON.stringify(intent)).then((snapshot) => {
    if (snapshot.focusedPaneId === paneId) requestTargetedCommand("rename-pane", paneId);
    else couldNot();
  }, couldNot);
}

function closeTerminalPane(params: PaletteItemActionParams): void {
  const { row, layout, spaces, onDismiss } = params;
  const paneId = paneOfRow(row, spaces);
  // The layout moves the keyboard itself when the pane that had it goes.
  if (paneId === layout?.focusedPaneId) closePalette(params);
  else onDismiss();
  if (!paneId) return;
  void SigoLayout.dispatch(
    JSON.stringify({ type: "closePane", paneId, disposition: "keep" }),
  ).catch(failed("Could not close the pane. Try again."));
}

/** Runs `act` on the Space of the row, once the palette is closed. */
function onSpace(act: (space: SpaceRef) => void) {
  return (params: PaletteItemActionParams) => {
    const { environmentId, coreId, targetId } = params.row;
    closePalette(params);
    if (coreId !== null) act({ environmentId, coreId, spaceId: targetId });
  };
}

/** One entry for each action a row can list, so none can fall back to opening the row. */
const ITEM_ACTIONS: Readonly<Record<PaletteActionId, (params: PaletteItemActionParams) => void>> = {
  "item.open": (params) => openRow(params),
  "command.run": (params) => openRow(params),
  "item.favorite": ({ row, layout, favorites, onCloseActions }) => {
    const ref = itemRefForPaletteRow(row, layout?.coreId || LOCAL_CORE_ID);
    if (ref) {
      const next = togglePaletteFavorite(favorites, ref);
      void SigoShortcuts.savePaletteFavorites(serializeFavorites(next));
    }
    onCloseActions();
  },
  "space.open": (params) => openRow(params),
  "space.new-tab": onSpace(nativeSidebarActions.createTerminal),
  "space.rename": onSpace((space) =>
    nativeSidebarActions.openSpace(space, () =>
      requestTargetedCommand("rename-space", spaceKey(space)),
    ),
  ),
  "space.open-in-finder": (params) => {
    const path = pathOfRow(params);
    closePalette(params);
    if (path) openInFinder(path);
  },
  "space.copy-path": (params) => {
    const path = pathOfRow(params);
    params.onDismiss();
    if (!path) return;
    void Clipboard.writeText(path).then(
      () => toast({ title: "Path copied" }),
      failed("Could not copy the path. Try again."),
    );
  },
  "space.new-worktree": onSpace((space) => openWorktreePicker("new", space)),
  "space.open-worktree": onSpace((space) => openWorktreePicker("open", space)),
  "terminal.open": (params) => openRow(params),
  "terminal.open-right": (params) => openRow(params, true),
  "terminal.rename": renameTerminal,
  "terminal.copy-id": ({ row, onDismiss }) => {
    onDismiss();
    copyTerminalId(row.copyId ?? row.targetId);
  },
  "terminal.close": closeTerminalPane,
};

export function executePaletteItemAction(params: PaletteItemActionParams): void {
  ITEM_ACTIONS[params.action.id](params);
}
