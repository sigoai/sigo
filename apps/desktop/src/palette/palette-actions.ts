import type { DesktopCommandId } from "@sigo/keymap";
import type { KeyEvent } from "nsh";
import {
  type LayoutShellSnapshot,
  SigoInbox,
  SigoLayout,
  SigoShortcuts,
  SigoWebSurface,
} from "sigo-native";

import { requestTargetedCommand, runDesktopCommand } from "../shortcuts/index.ts";
import { toast } from "../ui/index.ts";
import {
  advanceQuickSwitch,
  pushScope,
  QUICK_SWITCH_IDLE,
  stepQuickSwitch,
  type QuickSwitchPhase,
  type ScopeStack,
} from "./palette-model.ts";
import { isCmdOnly, isCtrlOnly, LOCAL_CORE_ID, LOCAL_ENVIRONMENT_ID } from "./palette-registry.ts";
import type {
  PaletteActionRowVm,
  PaletteQueryResultVm,
  PaletteResultRowVm,
} from "./palette-types.ts";

/** Goes to the terminal of a row, on the core that has it: two cores can number them the same. */
export function focusTerminalIntent({ environmentId, coreId, targetId }: PaletteResultRowVm) {
  return {
    type: "focusTerminal",
    terminalId: targetId,
    ...(coreId !== null && { target: { environmentId, coreId } }),
  };
}

export function executePaletteRowActivation(params: {
  readonly row: PaletteResultRowVm | undefined;
  readonly alternate?: boolean;
  readonly layout: LayoutShellSnapshot | undefined;
  readonly onReset: () => void;
}): void {
  const { row, alternate = false, layout, onReset } = params;
  if (!row || row.disabled) return;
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
    void SigoShortcuts.closePalette();
    return;
  }
  if (row.inboxTarget && (row.inboxTarget.kind !== "terminal" || !alternate)) {
    const { kind } = row.inboxTarget;
    void SigoShortcuts.closePalette();
    void SigoInbox.openEntry(row.inboxTarget).catch(() => {
      toast({
        title: `Could not open the ${kind === "terminal" ? "terminal" : "Bot"}. Check its Computer and try again.`,
        tone: "danger",
      });
    });
    return;
  }
  if (row.itemKind === "tab") {
    void SigoLayout.dispatch(JSON.stringify({ type: "selectTab", tabId: row.targetId }));
    void SigoShortcuts.closePalette();
    return;
  }
  if (row.itemKind === "terminal" || row.itemKind === "inbox") {
    if (alternate) {
      void SigoLayout.dispatch(
        JSON.stringify({ type: "splitPane", direction: "right", terminal: row.targetId }),
      ).catch(() => {
        toast({
          title: "Could not open the terminal beside this pane. Open it on its own instead.",
          tone: "danger",
        });
      });
    } else {
      void SigoLayout.dispatch(JSON.stringify(focusTerminalIntent(row)));
    }
    void SigoShortcuts.closePalette();
    return;
  }
  if (row.itemKind === "computer") {
    void SigoShortcuts.closePalette();
    requestTargetedCommand("show-computer", row.targetId);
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
    // A Bot has one conversation, which is its page, so both rows open the tab the sidebar opens.
    const isConversation = row.itemKind === "bot-conversation";
    const isBot = isConversation || row.itemKind === "bot";
    void SigoWebSurface.openTab(
      isBot ? `bot:${row.targetId}` : `palette-${row.itemKind}-${row.targetId}`,
      row.targetRoute,
      // The tab has the name of the Bot, not its latest message.
      isConversation ? row.meta : row.fullTitle,
    ).catch(() => {
      // Non-fatal if web surface is unavailable.
    });
    return;
  }
  void SigoShortcuts.closePalette();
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
    ctrl.activateRow(ctrl.activeRow());
    return;
  }

  if (event.key === "Escape") {
    ctrl.handleEscape();
  }
}
