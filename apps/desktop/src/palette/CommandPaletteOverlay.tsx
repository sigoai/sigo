import { type Accessor, computed, effect, type KeyEvent, signal, untracked, View } from "nsh";
import {
  type PaletteIndexSliceVm,
  type ShortcutsSnapshot,
  type SidebarSpacesSliceVm,
  SigoShortcuts,
  type WebSurfaceSnapshot,
} from "sigo-native";

import { parseDesktopKeyboardPreferences, resolveDesktopBindings } from "../shortcuts/index.ts";
import { glassClass, glassStyle } from "../ui/index.ts";
import { dispatchPaletteKeyDown, executePaletteRowActivation } from "./palette-actions.ts";
import { type PaletteCommandSources, paletteCommandContext } from "./palette-command-context.ts";
import { buildFallbackPaletteProjection } from "./palette-fallback.ts";
import {
  buildPaletteQueryRequest,
  decodeInitialScope,
  encodeScopeStack,
  flatRowsFromProjection,
  flattenPaletteGroups,
  loadPaletteFavorites,
  loadPaletteMemory,
  popScope,
  QUICK_SWITCH_IDLE,
  stepQuickSwitch,
  type QuickSwitchPhase,
  type ScopeStack,
} from "./palette-model.ts";
import { usePrefill } from "./palette-prefill.ts";
import { paletteRange, SEARCH_ALL_KIND } from "./palette-range.ts";
import {
  actionsForPaletteRow,
  executePaletteItemAction,
  filterPaletteActions,
} from "./palette-row-actions.ts";
import { createSpaceIcons, queryIndex, searchWebSurface } from "./palette-sources.ts";
import type {
  PaletteActionRowVm,
  PaletteQueryResultVm,
  PaletteResultRowVm,
} from "./palette-types.ts";
import { currentRowIds } from "./palette-visits.ts";
import { PaletteActionsOverlay } from "./PaletteActionsOverlay.tsx";
import { PaletteFoot } from "./PaletteFoot.tsx";
import { PaletteHeader, PaletteResultsList } from "./PaletteResultsList.tsx";
import { usePaletteChords } from "./use-palette-chords.ts";

export interface CommandPaletteOverlayProps extends PaletteCommandSources {
  readonly shortcuts: Accessor<ShortcutsSnapshot>;
  readonly paletteIndex?: Accessor<PaletteIndexSliceVm>;
  readonly sidebarSpaces?: Accessor<SidebarSpacesSliceVm>;
  readonly webSurface?: Accessor<WebSurfaceSnapshot>;
  readonly signedIn?: Accessor<boolean>;
  /** Deterministic overrides for `DeskPalette` fixture captures (`SIGO-1109`). */
  readonly fixtureOpen?: boolean;
  readonly fixtureQuery?: string;
  readonly fixtureProjection?: PaletteQueryResultVm;
  readonly fixtureActionsOpen?: boolean;
  readonly fixtureActions?: readonly PaletteActionRowVm[];
  readonly fixtureActiveId?: string;
  readonly fixtureQuickSwitchPhase?: QuickSwitchPhase;
}

/**
 * Command palette (`⌘K`), a glass panel of one size over the window: every `DeskPalette.dc.html`
 * view, Rust-indexed cross-type search, async Web surface results and the Actions of a row (`DP-104`..`DP-106`, `DP-116`, `DU-010`, `SIGO-1109`).
 */
export function CommandPaletteOverlay(props: CommandPaletteOverlayProps) {
  const query = signal(props.fixtureQuery ?? "");
  const stackOverride = signal<ScopeStack | null>(null);
  const selectedId = signal(props.fixtureActiveId ?? "");
  const actionsOpen = signal(Boolean(props.fixtureActionsOpen));
  const actionsQuery = signal("");
  const actionsSelectedIndex = signal(0);
  const quickSwitchOverride = signal<QuickSwitchPhase | null>(null);
  /** Widens this search to every computer; the next one starts as the sidebar again. */
  const everywhere = signal(false);
  const rustProjection = signal<PaletteQueryResultVm | null>(null);

  const isOpen = computed(() =>
    props.fixtureOpen !== undefined ? props.fixtureOpen : props.shortcuts().palette.open,
  );
  const signedIn = computed(() => props.signedIn?.() ?? true);
  const effective = computed(() =>
    resolveDesktopBindings(parseDesktopKeyboardPreferences(props.shortcuts().preferences)),
  );
  const commandContext = computed(() => paletteCommandContext(props));
  const memory = computed(() => loadPaletteMemory(props.shortcuts().paletteMemory));
  const favorites = computed(() => loadPaletteFavorites(props.shortcuts().paletteFavorites));

  const activeStack = computed<ScopeStack>(() => {
    if (!isOpen()) return [];
    const custom = stackOverride();
    return (
      custom ?? decodeInitialScope(props.shortcuts().paletteInitialScope, props.layout?.().coreId)
    );
  });

  const activeQuickSwitch = computed<QuickSwitchPhase>(() => {
    if (props.fixtureQuickSwitchPhase) return props.fixtureQuickSwitchPhase;
    if (!isOpen()) return QUICK_SWITCH_IDLE;
    const custom = quickSwitchOverride();
    if (custom !== null) return custom;
    return props.shortcuts().paletteInitialScope === "spaces" ? "held" : QUICK_SWITCH_IDLE;
  });

  // A scope searches every computer: `⌘P` goes back to the last Space, wherever it is.
  const range = computed(() =>
    activeStack().length > 0 ? null : paletteRange(props.sidebarSpaces?.(), everywhere()),
  );

  const workspaces = () => props.paletteIndex?.().workspaces ?? [];
  const currentIds = computed(() => currentRowIds(props, signedIn()));

  // Query the Rust `sigo-shell-client` palette index whenever query, scope, or index slice changes.
  effect(() => {
    if (props.fixtureProjection || !isOpen()) return;
    // Track paletteIndex slice updates reactively.
    void props.paletteIndex?.();
    const request = buildPaletteQueryRequest({
      query: query(),
      stack: activeStack(),
      actionsOpen: actionsOpen(),
      quickSwitchPhase: activeQuickSwitch(),
      selectedId: selectedId(),
      context: commandContext(),
      effective: effective(),
      memory: memory(),
      favorites: favorites(),
      webResults: props.paletteIndex?.().webResults ?? [],
      currentIds: currentIds(),
      rangeEnvironmentId: range()?.environmentId ?? null,
      signedIn: signedIn(),
    });
    const result = queryIndex(request);
    if (result) rustProjection.set(result);
  });

  searchWebSurface({
    enabled: () => !props.fixtureProjection && isOpen() && activeStack().length === 0,
    query,
    webSurface: props.webSurface,
  });

  const projection = computed<PaletteQueryResultVm>(() => {
    const known = props.fixtureProjection ?? rustProjection();
    if (known) return known;
    const build = () =>
      buildFallbackPaletteProjection({
        query: query(),
        stack: activeStack(),
        actionsOpen: actionsOpen(),
        quickSwitchPhase: activeQuickSwitch(),
        context: commandContext(),
        paletteIndex: props.paletteIndex?.(),
        effective: effective(),
        signedIn: signedIn(),
      });
    // Nobody sees it while it is closed, so what happens then does not list every Command again.
    return isOpen() ? build() : untracked(build);
  });

  const flatRows = computed(() => flatRowsFromProjection(projection()));
  const listEntries = computed(() => flattenPaletteGroups(projection().groups));
  const activeId = computed(() => selectedId() || projection().defaultSelectedId);
  const activeRow = computed(() => {
    const id = activeId();
    // Without a chosen row nothing runs: another row in its place would be a guess (ADR-0065).
    return flatRows().find((row) => row.id === id);
  });

  const availableActions = computed<readonly PaletteActionRowVm[]>(() => {
    const base =
      props.fixtureActions ??
      actionsForPaletteRow(
        activeRow(),
        favorites(),
        workspaces(),
        props.sidebarSpaces?.(),
        props.layout?.().coreId,
      );
    return filterPaletteActions(base, actionsQuery());
  });

  usePrefill(isOpen, everywhere, query);

  function resetLocalState() {
    query.set("");
    stackOverride.set(null);
    selectedId.set("");
    actionsOpen.set(false);
    actionsQuery.set("");
    actionsSelectedIndex.set(0);
    quickSwitchOverride.set(null);
  }

  function mirrorState() {
    if (props.fixtureOpen !== undefined) return;
    void SigoShortcuts.syncPaletteState({
      open: props.shortcuts().palette.open,
      initialScope: props.shortcuts().paletteInitialScope,
      query: query(),
      scopeStack: encodeScopeStack(activeStack()),
      selectedId: activeId(),
      actionsOpen: actionsOpen(),
      quickSwitchPhase: activeQuickSwitch(),
      restorePaneId: props.shortcuts().paletteRestorePaneId,
    });
  }

  function closeAndRestoreFocus() {
    const restorePaneId = props.shortcuts().paletteRestorePaneId;
    resetLocalState();
    void SigoShortcuts.closePalette();
    if (restorePaneId) {
      void SigoShortcuts.focusTerminalPane(restorePaneId);
    }
  }

  function searchEverywhere(next: boolean) {
    everywhere.set(next);
    selectedId.set("");
    actionsOpen.set(false);
    mirrorState();
  }

  function activateRow(row: PaletteResultRowVm | undefined, alternate = false) {
    if (row?.itemKind === SEARCH_ALL_KIND) {
      searchEverywhere(true);
      return;
    }
    executePaletteRowActivation({
      row,
      alternate,
      layout: props.layout?.(),
      onReset: resetLocalState,
    });
  }

  function runAction(action: PaletteActionRowVm, row: PaletteResultRowVm) {
    executePaletteItemAction({
      action,
      row,
      layout: props.layout?.(),
      spaces: props.sidebarSpaces?.(),
      workspaces: workspaces(),
      favorites: favorites(),
      onReset: resetLocalState,
      onDismiss: closeAndRestoreFocus,
      onCloseActions: () => {
        actionsOpen.set(false);
        actionsQuery.set("");
        mirrorState();
      },
    });
  }

  function moveSelection(delta: number) {
    const rows = flatRows();
    if (rows.length === 0) return;
    const currentIndex = rows.findIndex((row) => row.id === activeId());
    const start = currentIndex === -1 ? (delta > 0 ? -1 : 0) : currentIndex;
    const next = rows[(start + delta + rows.length) % rows.length];
    if (next) {
      selectedId.set(next.id);
      mirrorState();
    }
  }

  function handlePopScope() {
    if (activeStack().length === 0) return;
    stackOverride.set(popScope(activeStack()));
    quickSwitchOverride.set(QUICK_SWITCH_IDLE);
    selectedId.set("");
    mirrorState();
  }

  function handleEscape() {
    if (actionsOpen()) {
      actionsOpen.set(false);
      actionsQuery.set("");
      mirrorState();
      return;
    }
    if (activeQuickSwitch() === "switching") {
      closeAndRestoreFocus();
      return;
    }
    if (query().length > 0) {
      query.set("");
      selectedId.set("");
      mirrorState();
      return;
    }
    if (activeStack().length > 0) {
      handlePopScope();
      return;
    }
    closeAndRestoreFocus();
  }

  function toggleActions() {
    if (!actionsOpen() && availableActions().length === 0) return;
    actionsOpen.set(!actionsOpen());
    actionsQuery.set("");
    actionsSelectedIndex.set(0);
    mirrorState();
  }

  /** What Return does, for a press on its button. */
  function choose() {
    const row = activeRow();
    const action = availableActions()[actionsSelectedIndex()];
    if (!actionsOpen()) activateRow(row);
    else if (row && action) runAction(action, row);
  }

  const spaceIcon = createSpaceIcons(isOpen, () => props.sidebarSpaces?.());

  usePaletteChords(isOpen, {
    onActions: toggleActions,
    onAlternate: () => {
      if (!actionsOpen()) activateRow(activeRow(), true);
    },
  });

  function handleKeyDown(event: KeyEvent) {
    dispatchPaletteKeyDown(event, {
      activeStack,
      activeQuickSwitch,
      actionsOpen,
      availableActions,
      actionsSelectedIndex,
      projection,
      flatRows,
      activeId,
      activeRow,
      coreId: () => props.layout?.().coreId ?? "",
      setQuickSwitch: (phase) => quickSwitchOverride.set(phase),
      setActionsSelectedIndex: (idx) => actionsSelectedIndex.set(idx),
      setSelectedId: (id) => selectedId.set(id),
      setStack: (stack) => stackOverride.set(stack),
      setQuery: (q) => query.set(q),
      moveSelection,
      activateRow,
      runAction,
      handleEscape,
      mirrorState,
    });
  }

  function handleKeyUp(event: KeyEvent) {
    if (event.key !== "Meta" && event.key !== "Super" && event.key !== "Command") return;
    const row = activeRow();
    const step = stepQuickSwitch(activeQuickSwitch(), {
      kind: "release",
      selectionAvailable: Boolean(row && !row.disabled),
    });
    quickSwitchOverride.set(step.phase);
    if (step.effect === "commit") {
      activateRow(row);
    }
  }

  return (
    <>
      {isOpen() ? (
        <View class="absolute inset-0 z-50">
          {/* Beside the panel, not around it, so that a press in the panel does not close it. */}
          <View
            testID="command-palette-backdrop"
            class="absolute inset-0"
            onPress={closeAndRestoreFocus}
          />
          <View
            testID="command-palette-dialog"
            role="dialog"
            accessibilityLabel="Search"
            class="absolute inset-x-0 top-[12%] bottom-[8%] items-center"
            style={{ pointerEvents: "box-none" }}
            onKeyDown={handleKeyDown}
            onKeyUp={handleKeyUp}
          >
            <View
              testID="command-palette-panel"
              // One size, whatever is found: nothing jumps while a person types.
              class={`relative w-[750px] max-w-[92%] h-[474px] max-h-full rounded-(--radius-bubble) corner-squircle overflow-hidden ${glassClass("bg-surface-popover border border-line-overlay shadow-xl")}`}
              style={glassStyle("panel")}
            >
              <PaletteHeader
                chips={() => projection().chips}
                query={query}
                placeholder={() => projection().placeholder}
                hasKeyboard={() => !actionsOpen()}
                range={range}
                onEverywhere={searchEverywhere}
                onPopScope={handlePopScope}
                onQueryChange={(value) => {
                  query.set(value);
                  selectedId.set("");
                  if (value.length > 0 && activeQuickSwitch() !== QUICK_SWITCH_IDLE) {
                    quickSwitchOverride.set(QUICK_SWITCH_IDLE);
                  }
                  mirrorState();
                }}
                onMoveSelection={moveSelection}
                onSubmit={() => activateRow(activeRow())}
                onEscape={handleEscape}
                onBackspaceEmpty={handlePopScope}
              />

              <PaletteResultsList
                entries={listEntries}
                listLabel={() => projection().listLabel}
                activeId={activeId}
                quickSwitchPhase={activeQuickSwitch}
                spaceIcon={spaceIcon}
                onSelectRow={(row) => activateRow(row)}
              />

              {actionsOpen() && activeRow() ? (
                <PaletteActionsOverlay
                  itemTitle={activeRow()!.fullTitle}
                  actions={availableActions()}
                  selectedIndex={actionsSelectedIndex()}
                  query={actionsQuery()}
                  onQueryChange={(v) => actionsQuery.set(v)}
                  onSelectIndex={(idx) => actionsSelectedIndex.set(idx)}
                  onRunAction={(act) => runAction(act, activeRow()!)}
                  onEscape={() => {
                    actionsOpen.set(false);
                    actionsQuery.set("");
                    mirrorState();
                  }}
                />
              ) : null}

              <PaletteFoot
                hints={() => projection().hints}
                onAction={(action) => (action === "choose" ? choose() : toggleActions())}
              />
            </View>
          </View>
        </View>
      ) : null}
    </>
  );
}
