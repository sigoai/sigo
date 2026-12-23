import type { DesktopCommandId } from "@sigo/keymap";
import type { KeyEvent } from "nsh";
import {
  type LayoutShellSnapshot,
  SigoInbox,
  SigoLayout,
  SigoShortcuts,
  SigoWebSurface,
} from "sigo-native";

import { runDesktopCommand } from "../shortcuts/index.ts";
import { toast } from "../ui/index.ts";
import {
  advanceQuickSwitch,
  currentTimestampMs,
  itemRefForPaletteRow,
  pushScope,
  QUICK_SWITCH_IDLE,
  recordPaletteVisit,
  serializeFavorites,
  serializePaletteMemory,
  stepQuickSwitch,
  togglePaletteFavorite,
  type Favorites,
  type PaletteMemory,
  type QuickSwitchPhase,
  type ScopeStack,
} from "./palette-model.ts";
import { isCmdOnly, isCtrlOnly, LOCAL_CORE_ID, LOCAL_ENVIRONMENT_ID } from "./palette-registry.ts";
import type {
  PaletteActionRowVm,
  PaletteQueryResultVm,
  PaletteResultRowVm,
} from "./palette-types.ts";

export function executePaletteRowActivation(params: {
  readonly row: PaletteResultRowVm | undefined;
  readonly alternate?: boolean;
  readonly layout: LayoutShellSnapshot | undefined;
  readonly memory: PaletteMemory;
  readonly onReset: () => void;
}): void {
  const { row, alternate = false, layout, memory, onReset } = params;
  if (!row || row.disabled) return;
  const ref = itemRefForPaletteRow(row, layout?.coreId || LOCAL_CORE_ID);
  if (ref) {
    const nextMemory = recordPaletteVisit(memory, ref, currentTimestampMs());
    void SigoShortcuts.savePaletteMemory(serializePaletteMemory(nextMemory));
  }
  onReset();

  if (row.itemKind === "space") {
    const { environmentId, coreId, targetId } = row;
    void SigoLayout.dispatch(
      JSON.stringify({
        type: "selectSpace",
        spaceId: targetId,
        ...(coreId !== null && { target: { environmentId, coreId } }),
      }),
    ).catch((error: unknown) => {
      toast({
        title: `Could not open ${row.fullTitle}`,
        description: error instanceof Error ? error.message : "Check its Computer and try again.",
        tone: "danger",
      });
    });
    void SigoShortcuts.recordSpaceVisit(row.targetId);
    void SigoShortcuts.closePalette();
    return;
  }
  if (row.inboxTarget && (row.inboxTarget.kind === "botTask" || !alternate)) {
    const { kind } = row.inboxTarget;
    void SigoShortcuts.closePalette();
    void SigoInbox.openEntry(row.inboxTarget).catch(() => {
      toast({
        title: `Could not open the ${kind === "botTask" ? "Bot" : "terminal"}. Check its Computer and try again.`,
        tone: "danger",
      });
    });
    return;
  }
  if (row.itemKind === "terminal" || row.itemKind === "inbox") {
    if (alternate) {
      void SigoLayout.dispatch(
        JSON.stringify({ type: "splitPane", direction: "right", terminalId: row.targetId }),
      );
    } else {
      const tabs = layout?.tabs ?? [];
      if (tabs.some((tab) => tab.id === row.targetId)) {
        void SigoLayout.dispatch(JSON.stringify({ type: "selectTab", tabId: row.targetId }));
      } else {
        void SigoLayout.dispatch(
          JSON.stringify({ type: "focusTerminal", terminalId: row.targetId }),
        );
      }
    }
    void SigoShortcuts.closePalette();
    return;
  }
  if (row.itemKind === "settings-page") {
    void SigoShortcuts.closePalette();
    void SigoShortcuts.setSettingsState(true, row.targetId);
    return;
  }
  if (row.itemKind === "command") {
    void SigoShortcuts.closePalette();
    runDesktopCommand(row.targetId as DesktopCommandId, layout);
    return;
  }
  if (row.targetRoute) {
    void SigoShortcuts.closePalette();
    void SigoWebSurface.openTab(
      `palette-${row.itemKind}-${row.targetId}`,
      row.targetRoute,
      row.fullTitle,
    ).catch(() => {
      // Non-fatal if web surface is unavailable.
    });
    return;
  }
  void SigoShortcuts.closePalette();
}

export function executePaletteItemAction(params: {
  readonly action: PaletteActionRowVm;
  readonly row: PaletteResultRowVm;
  readonly layout: LayoutShellSnapshot | undefined;
  readonly memory: PaletteMemory;
  readonly favorites: Favorites;
  readonly onReset: () => void;
  readonly onCloseActions: () => void;
}): void {
  const { action, row, layout, memory, favorites, onReset, onCloseActions } = params;
  if (action.id.endsWith(".favorite")) {
    const ref = itemRefForPaletteRow(row, layout?.coreId || LOCAL_CORE_ID);
    if (ref) {
      const nextFavs = togglePaletteFavorite(favorites, ref);
      void SigoShortcuts.savePaletteFavorites(serializeFavorites(nextFavs));
    }
    onCloseActions();
    return;
  }
  if (action.id === "space.new-tab") {
    void SigoLayout.dispatch(JSON.stringify({ type: "createTab" }));
    onReset();
    void SigoShortcuts.closePalette();
    return;
  }
  if (action.id === "terminal.open-right" || action.id === "space.open-new-window") {
    executePaletteRowActivation({ row, alternate: true, layout, memory, onReset });
    return;
  }
  if (action.id === "terminal.close") {
    void SigoLayout.dispatch(JSON.stringify({ type: "closePane" }));
    onReset();
    void SigoShortcuts.closePalette();
    return;
  }
  executePaletteRowActivation({ row, layout, memory, onReset });
}

export interface PaletteKeyDownController {
  readonly activeStack: () => ScopeStack;
  readonly activeQuickSwitch: () => QuickSwitchPhase;
  readonly actionsOpen: () => boolean;
  readonly availableActions: () => readonly PaletteActionRowVm[];
  readonly actionsSelectedIndex: () => number;
  readonly projection: () => PaletteQueryResultVm;
  readonly flatRows: () => readonly PaletteResultRowVm[];
  readonly activeId: () => string;
  readonly activeRow: () => PaletteResultRowVm | undefined;
  readonly coreId: () => string;
  readonly setQuickSwitch: (phase: QuickSwitchPhase) => void;
  readonly setActionsOpen: (open: boolean) => void;
  readonly setActionsQuery: (query: string) => void;
  readonly setActionsSelectedIndex: (index: number) => void;
  readonly setSelectedId: (id: string) => void;
  readonly setStack: (stack: ScopeStack) => void;
  readonly setQuery: (query: string) => void;
  readonly moveSelection: (delta: number) => void;
  readonly activateRow: (row: PaletteResultRowVm | undefined, alternate?: boolean) => void;
  readonly runAction: (action: PaletteActionRowVm, row: PaletteResultRowVm) => void;
  readonly handleEscape: () => void;
  readonly mirrorState: () => void;
}

export function dispatchPaletteKeyDown(event: KeyEvent, ctrl: PaletteKeyDownController): void {
  if (event.isComposing) {
    const stepped = stepQuickSwitch(ctrl.activeQuickSwitch(), { kind: "composition" });
    ctrl.setQuickSwitch(stepped.phase);
    return;
  }

  if (isCtrlOnly(event.modifiers)) {
    const lower = event.key.toLowerCase();
    if (lower === "j" || lower === "n") {
      ctrl.moveSelection(1);
      return;
    }
    if (lower === "k" || lower === "p") {
      ctrl.moveSelection(-1);
      return;
    }
  }

  if (event.key === "ArrowDown") {
    if (ctrl.actionsOpen()) {
      const list = ctrl.availableActions();
      if (list.length > 0)
        ctrl.setActionsSelectedIndex((ctrl.actionsSelectedIndex() + 1) % list.length);
    } else {
      ctrl.moveSelection(1);
    }
    return;
  }
  if (event.key === "ArrowUp") {
    if (ctrl.actionsOpen()) {
      const list = ctrl.availableActions();
      if (list.length > 0) {
        ctrl.setActionsSelectedIndex((ctrl.actionsSelectedIndex() - 1 + list.length) % list.length);
      }
    } else {
      ctrl.moveSelection(-1);
    }
    return;
  }

  const cmdOnly = isCmdOnly(event.modifiers);
  if (cmdOnly && event.key.toLowerCase() === "k") {
    ctrl.setActionsOpen(!ctrl.actionsOpen());
    ctrl.setActionsQuery("");
    ctrl.setActionsSelectedIndex(0);
    ctrl.mirrorState();
    return;
  }

  const topScope = ctrl.activeStack().at(-1);
  if (
    cmdOnly &&
    event.key.toLowerCase() === "p" &&
    topScope?.kind === "items" &&
    topScope.itemKind === "space"
  ) {
    const step = stepQuickSwitch(ctrl.activeQuickSwitch(), {
      kind: "press",
      repeat: event.repeat,
      composing: event.isComposing,
    });
    ctrl.setQuickSwitch(step.phase);
    if (step.effect === "advance") {
      const rows = ctrl.flatRows().map((r) => ({ id: r.id, available: !r.disabled }));
      const nextId = advanceQuickSwitch(rows, ctrl.activeId(), 1);
      if (nextId) ctrl.setSelectedId(nextId);
    }
    ctrl.mirrorState();
    return;
  }

  if (cmdOnly && topScope?.kind === "inside" && /^[1-9]$/.test(event.key)) {
    const tabIndex = Number(event.key) - 1;
    const firstRow = ctrl.projection().groups[tabIndex]?.rows[0];
    if (firstRow) ctrl.activateRow(firstRow);
    return;
  }

  if (event.key === "Tab" && !event.modifiers.platform && !event.modifiers.control) {
    const row = ctrl.activeRow();
    if (row && row.enterable && row.itemKind === "space") {
      ctrl.setStack(
        pushScope(ctrl.activeStack(), {
          kind: "inside",
          container: {
            kind: "space",
            environmentId: row.environmentId || LOCAL_ENVIRONMENT_ID,
            coreId: row.coreId ?? (ctrl.coreId() || LOCAL_CORE_ID),
            spaceId: row.targetId,
          },
        }),
      );
      ctrl.setQuery("");
      ctrl.setSelectedId("");
      ctrl.setQuickSwitch(QUICK_SWITCH_IDLE);
      ctrl.mirrorState();
    }
    return;
  }

  if (event.key === "Enter") {
    if (ctrl.actionsOpen()) {
      const row = ctrl.activeRow();
      const act =
        ctrl.availableActions()[ctrl.actionsSelectedIndex()] ?? ctrl.availableActions()[0];
      if (row && act) ctrl.runAction(act, row);
      return;
    }
    ctrl.activateRow(ctrl.activeRow(), cmdOnly);
    return;
  }

  if (event.key === "Escape") {
    ctrl.handleEscape();
  }
}
