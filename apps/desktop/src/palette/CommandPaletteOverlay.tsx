import type { DesktopCommandId } from "@sigo/keymap";
import { type Accessor, computed, type KeyEvent, signal, View } from "nsh";
import {
  type LayoutShellSnapshot,
  type ShortcutsSnapshot,
  SigoLayout,
  SigoShortcuts,
} from "sigo-native";

import {
  parseDesktopKeyboardPreferences,
  resolveDesktopBindings,
  runDesktopCommand,
  shortcutSurfaceTokens,
} from "../shortcuts/index.ts";
import {
  actionsForPaletteItem,
  advanceQuickSwitch,
  currentTimestampMs,
  decodeInitialScope,
  encodeScopeStack,
  loadPaletteFavorites,
  loadPaletteMemory,
  popScope,
  projectPalette,
  pushScope,
  QUICK_SWITCH_IDLE,
  recordPaletteVisit,
  resolvePaletteKey,
  serializeFavorites,
  serializePaletteMemory,
  stepQuickSwitch,
  togglePaletteFavorite,
  type ItemAction,
  type PaletteResult,
  type QuickSwitchPhase,
  type ScopeStack,
} from "./palette-model.ts";
import { buildEscapePalettePress, isCmdOnly, isCtrlOnly } from "./palette-registry.ts";
import { PaletteHeader, PaletteResultsList } from "./PaletteResultsList.tsx";

export interface CommandPaletteOverlayProps {
  readonly shortcuts: Accessor<ShortcutsSnapshot>;
  readonly layout?: Accessor<LayoutShellSnapshot>;
}

/**
 * Single native Command palette matching `DeskPalette.dc.html` (ADR-0065, ADR-0087,
 * `DP-104`, `DP-105`, `DP-106`, `DP-116`).
 */
export function CommandPaletteOverlay(props: CommandPaletteOverlayProps) {
  const query = signal("");
  const stackOverride = signal<ScopeStack | null>(null);
  const selectedId = signal("");
  const actionsOpen = signal(false);
  const quickSwitchOverride = signal<QuickSwitchPhase | null>(null);

  const tokens = computed(() => shortcutSurfaceTokens(props.layout?.().theme ?? "dark"));
  const effective = computed(() =>
    resolveDesktopBindings(parseDesktopKeyboardPreferences(props.shortcuts().preferencesJson)),
  );
  const memory = computed(() => loadPaletteMemory(props.shortcuts().paletteMemoryJson));
  const favorites = computed(() => loadPaletteFavorites(props.shortcuts().paletteFavoritesJson));

  const activeStack = computed<ScopeStack>(() => {
    const snap = props.shortcuts();
    if (!snap.paletteOpen) return [];
    const custom = stackOverride();
    return custom ?? decodeInitialScope(snap.paletteInitialScope, props.layout?.().coreId);
  });

  const activeQuickSwitch = computed<QuickSwitchPhase>(() => {
    const snap = props.shortcuts();
    if (!snap.paletteOpen) return QUICK_SWITCH_IDLE;
    const custom = quickSwitchOverride();
    if (custom !== null) return custom;
    return snap.paletteInitialScope === "spaces" ? "held" : QUICK_SWITCH_IDLE;
  });

  const projection = computed(() =>
    projectPalette({
      query: query(),
      stack: activeStack(),
      actionsOpen: actionsOpen(),
      quickSwitchPhase: activeQuickSwitch(),
      layout: props.layout?.(),
      effective: effective(),
      memory: memory(),
      favorites: favorites(),
    }),
  );

  function resetLocalState() {
    query.set("");
    stackOverride.set(null);
    selectedId.set("");
    actionsOpen.set(false);
    quickSwitchOverride.set(null);
  }

  function mirrorState() {
    void SigoShortcuts.syncPaletteState(
      JSON.stringify({
        open: props.shortcuts().paletteOpen,
        initialScope: props.shortcuts().paletteInitialScope,
        query: query(),
        scopeStack: encodeScopeStack(activeStack()),
        selectedId: selectedId() || projection().defaultSelectedId,
        actionsOpen: actionsOpen(),
        quickSwitchPhase: activeQuickSwitch(),
        restorePaneId: props.shortcuts().paletteRestorePaneId,
      }),
    );
  }

  function closeAndRestoreFocus() {
    const restorePaneId = props.shortcuts().paletteRestorePaneId;
    resetLocalState();
    void SigoShortcuts.closePalette();
    if (restorePaneId) {
      void SigoShortcuts.focusTerminalPane(restorePaneId);
    }
  }

  function activateRow(row: PaletteResult | undefined) {
    if (!row || row.item.accessories?.unavailable) return;
    const ref = row.item.ref;
    const nextMemory = recordPaletteVisit(memory(), ref, currentTimestampMs());
    void SigoShortcuts.savePaletteMemory(serializePaletteMemory(nextMemory));
    resetLocalState();

    if (ref.kind === "space") {
      void SigoLayout.dispatch(JSON.stringify({ type: "selectSpace", spaceId: ref.spaceId }));
      void SigoShortcuts.recordSpaceVisit(ref.spaceId);
      void SigoShortcuts.closePalette();
      return;
    }
    if (ref.kind === "terminal") {
      const tabs = props.layout?.().tabs ?? [];
      if (tabs.some((tab) => tab.id === ref.address)) {
        void SigoLayout.dispatch(JSON.stringify({ type: "selectTab", tabId: ref.address }));
      } else {
        void SigoLayout.dispatch(
          JSON.stringify({ type: "focusTerminal", terminalId: ref.address }),
        );
      }
      void SigoShortcuts.closePalette();
      return;
    }
    if (ref.kind === "settings-page") {
      void SigoShortcuts.closePalette();
      void SigoShortcuts.setSettingsState(true, ref.pageId);
      return;
    }
    if (ref.kind === "command") {
      void SigoShortcuts.closePalette();
      runDesktopCommand(ref.commandId as DesktopCommandId, props.layout?.());
    }
  }

  function runItemAction(act: ItemAction, row: PaletteResult) {
    if (act.id.endsWith(".favorite")) {
      const nextFavs = togglePaletteFavorite(favorites(), row.item.ref);
      void SigoShortcuts.savePaletteFavorites(serializeFavorites(nextFavs));
      actionsOpen.set(false);
    } else if (act.id === "space.new-tab") {
      void SigoLayout.dispatch(JSON.stringify({ type: "createTab" }));
      resetLocalState();
      void SigoShortcuts.closePalette();
    } else {
      activateRow(row);
    }
  }

  function currentActiveRow(): PaletteResult | undefined {
    const proj = projection();
    const id = selectedId() || proj.defaultSelectedId;
    return proj.flatRows.find((row) => row.id === id) ?? proj.flatRows[0];
  }

  function moveSelection(delta: number) {
    const rows = projection().flatRows;
    if (rows.length === 0) return;
    const currentId = selectedId() || projection().defaultSelectedId;
    const currentIndex = rows.findIndex((row) => row.id === currentId);
    const start = currentIndex === -1 ? (delta > 0 ? -1 : 0) : currentIndex;
    const next = rows[(start + delta + rows.length) % rows.length];
    if (next) {
      selectedId.set(next.id);
      mirrorState();
    }
  }

  function handleKeyDown(event: KeyEvent) {
    if (event.isComposing) {
      const stepped = stepQuickSwitch(activeQuickSwitch(), { kind: "composition" });
      quickSwitchOverride.set(stepped.phase);
      return;
    }

    // DP-116: Ctrl+J / Ctrl+K / Ctrl+N / Ctrl+P navigate list items inside search input.
    if (isCtrlOnly(event.modifiers)) {
      const lower = event.key.toLowerCase();
      if (lower === "j" || lower === "n") {
        moveSelection(1);
        return;
      }
      if (lower === "k" || lower === "p") {
        moveSelection(-1);
        return;
      }
    }

    if (event.key === "ArrowDown") {
      moveSelection(1);
      return;
    }
    if (event.key === "ArrowUp") {
      moveSelection(-1);
      return;
    }

    // DP-106 / SIGO-741: Cmd+K inside palette toggles selected item's Actions panel.
    const cmdOnly = isCmdOnly(event.modifiers);
    if (cmdOnly && event.key.toLowerCase() === "k") {
      actionsOpen.set(!actionsOpen());
      mirrorState();
      return;
    }

    // DP-105: Cmd+P inside Spaces scope steps quick-switch (repeat never arms).
    const topScope = activeStack().at(-1);
    if (
      cmdOnly &&
      event.key.toLowerCase() === "p" &&
      topScope?.kind === "items" &&
      topScope.itemKind === "space"
    ) {
      const step = stepQuickSwitch(activeQuickSwitch(), {
        kind: "press",
        repeat: event.repeat,
        composing: event.isComposing,
      });
      quickSwitchOverride.set(step.phase);
      if (step.effect === "advance") {
        const rows = projection().flatRows.map((row) => ({
          id: row.id,
          available: !row.item.accessories?.unavailable,
        }));
        const nextId = advanceQuickSwitch(rows, selectedId() || projection().defaultSelectedId, 1);
        if (nextId) selectedId.set(nextId);
      }
      mirrorState();
      return;
    }

    if (event.key === "Enter" && !event.modifiers.platform && !event.modifiers.control) {
      activateRow(currentActiveRow());
      return;
    }

    if (event.key === "Escape") {
      handleEscapeKey();
      return;
    }

    const activeRow = currentActiveRow();
    applyPaletteAction(
      resolvePaletteKey(
        {
          key: event.key,
          composing: event.isComposing,
          metaKey: event.modifiers.platform,
          ctrlKey: event.modifiers.control,
          altKey: event.modifiers.alt,
          shiftKey: event.modifiers.shift,
        },
        {
          query: query(),
          stack: activeStack(),
          actionsOpen: actionsOpen(),
          selected: activeRow?.item,
        },
      ),
    );
  }

  function applyPaletteAction(action: ReturnType<typeof resolvePaletteKey>) {
    if (!action) return;
    switch (action.kind) {
      case "close-actions":
        actionsOpen.set(false);
        break;
      case "clear-query":
        query.set("");
        selectedId.set("");
        break;
      case "pop-scope":
        stackOverride.set(popScope(activeStack()));
        quickSwitchOverride.set(QUICK_SWITCH_IDLE);
        selectedId.set("");
        break;
      case "push-scope":
        query.set("");
        stackOverride.set(pushScope(activeStack(), action.scope));
        quickSwitchOverride.set(QUICK_SWITCH_IDLE);
        selectedId.set("");
        break;
      case "close":
        closeAndRestoreFocus();
        return;
    }
    mirrorState();
  }

  function handleEscapeKey() {
    if (activeQuickSwitch() === "switching") {
      const step = stepQuickSwitch(activeQuickSwitch(), { kind: "escape" });
      quickSwitchOverride.set(step.phase);
      if (step.effect === "dismiss") closeAndRestoreFocus();
      return;
    }
    applyPaletteAction(
      resolvePaletteKey(buildEscapePalettePress(), {
        query: query(),
        stack: activeStack(),
        actionsOpen: actionsOpen(),
        selected: currentActiveRow()?.item,
      }),
    );
  }

  function handleKeyUp(event: KeyEvent) {
    if (event.key !== "Meta" && event.key !== "Command" && event.key !== "Super") return;
    const active = currentActiveRow();
    const step = stepQuickSwitch(activeQuickSwitch(), {
      kind: "release",
      selectionAvailable: Boolean(active && !active.item.accessories?.unavailable),
    });
    quickSwitchOverride.set(step.phase);
    if (step.effect === "commit") {
      activateRow(active);
      return;
    }
    mirrorState();
  }

  return (
    <View testID="command-palette-host">
      {() => {
        if (!props.shortcuts().paletteOpen) return null;
        const proj = projection();
        const activeRow = currentActiveRow();
        const availableActions = activeRow
          ? actionsForPaletteItem(activeRow.item, favorites())
          : [];

        return (
          <View
            testID="command-palette-scrim"
            class="absolute inset-0 z-40 items-center px-4 pt-12"
            style={{ backgroundColor: tokens().fillScrim }}
            onKeyDown={handleKeyDown}
            onKeyUp={handleKeyUp}
          >
            <View
              testID="command-palette-dialog"
              role="dialog"
              accessibilityLabel="Command palette"
              class="w-full gap-1"
              style={{
                backgroundColor: tokens().surfacePopover,
                borderColor: tokens().lineHair,
                borderWidth: 1,
                borderRadius: tokens().radiusPanel,
              }}
            >
              <PaletteHeader
                chips={proj.chips}
                query={query()}
                placeholder={proj.placeholder}
                tokens={tokens()}
                onPopScope={() => {
                  stackOverride.set(popScope(activeStack()));
                  selectedId.set("");
                  mirrorState();
                }}
                onQueryChange={(value) => {
                  query.set(value);
                  selectedId.set("");
                  mirrorState();
                }}
                onSubmit={() => activateRow(activeRow)}
                onEscape={handleEscapeKey}
              />

              <PaletteResultsList
                groups={proj.groups}
                activeRow={activeRow}
                quickSwitchPhase={activeQuickSwitch()}
                actionsOpen={actionsOpen()}
                availableActions={availableActions}
                hintsLeft={proj.hintsLeft}
                hintsRight={proj.hintsRight}
                tokens={tokens()}
                onSelectRow={(row) => {
                  selectedId.set(row.id);
                  activateRow(row);
                }}
                onRunItemAction={runItemAction}
              />
            </View>
          </View>
        );
      }}
    </View>
  );
}
