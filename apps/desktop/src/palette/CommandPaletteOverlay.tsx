import { type Accessor, cleanup, computed, effect, type KeyEvent, keymap, signal, View } from "nsh";
import {
  type LayoutShellSnapshot,
  type PaletteIndexSliceVm,
  type ShortcutsSnapshot,
  type SidebarSpacesSliceVm,
  SigoProjection,
  SigoShortcuts,
  SigoWebSurface,
  type WebSurfaceSnapshot,
} from "sigo-native";

import { readyExplainerOn } from "../explainer-ready/ready-explainers.ts";
import { parseDesktopKeyboardPreferences, resolveDesktopBindings } from "../shortcuts/index.ts";
import { dispatchPaletteKeyDown, executePaletteRowActivation } from "./palette-actions.ts";
import { buildFallbackPaletteProjection } from "./palette-fallback.ts";
import {
  buildPaletteQueryRequestJson,
  decodeInitialScope,
  encodeScopeStack,
  flatRowsFromProjection,
  flattenPaletteGroups,
  loadPaletteFavorites,
  loadPaletteMemory,
  parsePaletteQueryResult,
  popScope,
  QUICK_SWITCH_IDLE,
  stepQuickSwitch,
  type QuickSwitchPhase,
  type ScopeStack,
} from "./palette-model.ts";
import {
  actionsForPaletteRow,
  executePaletteItemAction,
  filterPaletteActions,
} from "./palette-row-actions.ts";
import type {
  PaletteActionRowVm,
  PaletteQueryResultVm,
  PaletteResultRowVm,
} from "./palette-types.ts";
import { itemsInFront, rowIdsInFront } from "./palette-visits.ts";
import { PaletteActionsOverlay } from "./PaletteActionsOverlay.tsx";
import { PaletteFooter, PaletteHeader, PaletteResultsList } from "./PaletteResultsList.tsx";

export interface CommandPaletteOverlayProps {
  readonly shortcuts: Accessor<ShortcutsSnapshot>;
  readonly layout?: Accessor<LayoutShellSnapshot>;
  readonly paletteIndex?: Accessor<PaletteIndexSliceVm>;
  readonly sidebarSpaces?: Accessor<SidebarSpacesSliceVm>;
  readonly webSurface?: Accessor<WebSurfaceSnapshot>;
  readonly signedIn?: Accessor<boolean>;
  readonly sidebarCollapsed?: Accessor<boolean>;
  /** Deterministic overrides for `DeskPalette` fixture captures (`SIGO-1109`). */
  readonly fixtureOpen?: boolean;
  readonly fixtureQuery?: string;
  readonly fixtureProjection?: PaletteQueryResultVm;
  readonly fixtureActionsOpen?: boolean;
  readonly fixtureActions?: readonly PaletteActionRowVm[];
  readonly fixtureActiveId?: string;
  readonly fixtureQuickSwitchPhase?: QuickSwitchPhase;
}

const WEB_SEARCH_LIMIT = 8;
/** Recent can hold any page, so before anything is typed the Web surface lists all it may. */
const WEB_RECENT_LIMIT = 50;

/**
 * 680px native Command palette (`⌘K`) implementing all 12 `DeskPalette.dc.html` views,
 * Rust-indexed cross-type search, async Web surface results, and bottom-right 300px
 * Actions overlay (`DP-104`..`DP-106`, `DP-116`, `DU-010`, `SIGO-1109`).
 */
export function CommandPaletteOverlay(props: CommandPaletteOverlayProps) {
  const query = signal(props.fixtureQuery ?? "");
  const stackOverride = signal<ScopeStack | null>(null);
  const selectedId = signal(props.fixtureActiveId ?? "");
  const actionsOpen = signal(Boolean(props.fixtureActionsOpen));
  const actionsQuery = signal("");
  const actionsSelectedIndex = signal(0);
  const quickSwitchOverride = signal<QuickSwitchPhase | null>(null);
  const rustProjection = signal<PaletteQueryResultVm | null>(null);

  const isOpen = computed(() =>
    props.fixtureOpen !== undefined ? props.fixtureOpen : props.shortcuts().paletteOpen,
  );
  const signedIn = computed(() => props.signedIn?.() ?? true);
  const effective = computed(() =>
    resolveDesktopBindings(parseDesktopKeyboardPreferences(props.shortcuts().preferencesJson)),
  );
  const explainerReady = computed(
    () => readyExplainerOn(props.layout?.().focusedPaneId ?? "") !== undefined,
  );
  const memory = computed(() => loadPaletteMemory(props.shortcuts().paletteMemoryJson));
  const favorites = computed(() => loadPaletteFavorites(props.shortcuts().paletteFavoritesJson));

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

  const currentIds = computed(() => {
    const [layout, spaces, webSurface] = [props.layout, props.sidebarSpaces, props.webSurface];
    if (!layout || !spaces || !webSurface) return [];
    const inFront = itemsInFront({
      layout: layout(),
      spaces: spaces(),
      webSurface: webSurface(),
      settings: props.shortcuts(),
      signedIn: signedIn(),
    });
    return rowIdsInFront(inFront, props.paletteIndex?.().webResults ?? []);
  });

  // Query the Rust `sigo-shell-client` palette index whenever query, scope, or index slice changes.
  effect(() => {
    if (props.fixtureProjection || !isOpen()) return;
    // Track paletteIndex slice updates reactively.
    const indexVersion = props.paletteIndex?.().spaces.length ?? 0;
    const webVersion = props.paletteIndex?.().webResults.length ?? 0;
    void (indexVersion + webVersion);
    const requestJson = buildPaletteQueryRequestJson({
      query: query(),
      stack: activeStack(),
      actionsOpen: actionsOpen(),
      quickSwitchPhase: activeQuickSwitch(),
      selectedId: selectedId(),
      layout: props.layout?.(),
      effective: effective(),
      memory: memory(),
      favorites: favorites(),
      webResults: props.paletteIndex?.().webResults ?? [],
      currentIds: currentIds(),
      signedIn: signedIn(),
      sidebarCollapsed: Boolean(props.sidebarCollapsed?.()),
      explainerReady: explainerReady(),
    });
    try {
      const raw = SigoProjection.queryPalette(requestJson);
      const parsed = parsePaletteQueryResult(raw);
      if (parsed) rustProjection.set(parsed);
    } catch {
      // Fallback projection handles standalone fixtures without a live projection runtime.
    }
  });

  const webReady = computed(() => props.webSurface?.().host.kind === "ready");
  // Request async Web surface results (Tasks, Projects, Documents, Explainers) via SIGO-1106 bridge.
  effect(() => {
    if (props.fixtureProjection || !isOpen()) return;
    const q = query().trim();
    if (activeStack().length > 0) return;
    // Opening the palette alone never starts WebKit.
    if (!q && !webReady()) return;
    try {
      void SigoWebSurface.requestPaletteSearch(q, q ? WEB_SEARCH_LIMIT : WEB_RECENT_LIMIT);
    } catch {
      // Non-fatal when Web SPA is not ready; native results remain unblocked.
    }
  });

  const projection = computed<PaletteQueryResultVm>(() => {
    if (props.fixtureProjection) return props.fixtureProjection;
    const rust = rustProjection();
    if (rust) return rust;
    return buildFallbackPaletteProjection({
      query: query(),
      stack: activeStack(),
      actionsOpen: actionsOpen(),
      quickSwitchPhase: activeQuickSwitch(),
      layout: props.layout?.(),
      paletteIndex: props.paletteIndex?.(),
      effective: effective(),
      signedIn: signedIn(),
      sidebarCollapsed: Boolean(props.sidebarCollapsed?.()),
      explainerReady: explainerReady(),
    });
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
        props.sidebarSpaces?.(),
        props.layout?.().coreId,
      );
    return filterPaletteActions(base, actionsQuery());
  });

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
    void SigoShortcuts.syncPaletteState(
      JSON.stringify({
        open: props.shortcuts().paletteOpen,
        initialScope: props.shortcuts().paletteInitialScope,
        query: query(),
        scopeStack: encodeScopeStack(activeStack()),
        selectedId: activeId(),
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

  function activateRow(row: PaletteResultRowVm | undefined, alternate = false) {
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

  // The search fields keep Command chords from the dialog's `onKeyDown`, and the app's own Cmd+K
  // would only open this palette again. The newest binding of a keystroke runs.
  effect(() => {
    if (!isOpen()) return;
    const inPalette = { when: "always", overFocused: true } as const;
    const unbindActions = keymap.bind(
      "cmd+k",
      () => {
        actionsOpen.set(!actionsOpen());
        actionsQuery.set("");
        actionsSelectedIndex.set(0);
        mirrorState();
      },
      inPalette,
    );
    const unbindAlternate = keymap.bind(
      "cmd+enter",
      () => {
        if (!actionsOpen()) activateRow(activeRow(), true);
      },
      inPalette,
    );
    cleanup(() => {
      unbindActions();
      unbindAlternate();
    });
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
        <View
          testID="command-palette-backdrop"
          class="absolute inset-0 z-50 bg-fill-scrim"
          onPress={closeAndRestoreFocus}
        >
          <View
            testID="command-palette-dialog"
            role="dialog"
            accessibilityLabel="Search"
            class="absolute left-0 right-0 top-[120px] items-center"
            onKeyDown={handleKeyDown}
            onKeyUp={handleKeyUp}
          >
            <View class="relative w-[680px] max-w-[92%] rounded-(--radius-panel) corner-squircle bg-surface-popover border border-line-hair overflow-hidden">
              <PaletteHeader
                chips={() => projection().chips}
                query={query}
                placeholder={() => projection().placeholder}
                hasKeyboard={() => !actionsOpen()}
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
                actionsOpen={actionsOpen}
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

              <PaletteFooter
                hintsLeft={() => projection().hintsLeft}
                hintsRight={() => projection().hintsRight}
              />
            </View>
          </View>
        </View>
      ) : null}
    </>
  );
}
