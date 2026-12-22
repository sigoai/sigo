import { type Accessor, cleanup, computed, signal, View, type ViewRef } from "nsh";
import {
  type AgentAvailabilityVm,
  type LayoutShellSnapshot,
  type ScratchSnapshot,
  SigoLayout,
  SigoScratch,
  type TabBarSliceVm,
} from "sigo-native";

import { registerComponentCommand } from "../../shortcuts/index.ts";
import { IconButton, popupMenu, Scroll, Tabs, toast } from "../../ui/index.ts";
import { type PaneDragPayload, registerTabBarDropMeasurer } from "../drag/index.ts";
import { scratchMenuStateFromSnapshot } from "../scratch/scratch-sheet-model.ts";
import { createAgentAvailabilityCache } from "./agent-availability-cache.ts";
import {
  adaptLayoutToTabBarSlice,
  type AgentPresetId,
  buildCreateMenuEntries,
  buildTabContextMenuEntries,
  computeTabDropIndex,
  computeTabStripLayout,
  isRemoteVersionConflict,
  TAB_FADING_EDGE_LENGTH,
} from "./tab-bar-model.ts";
import {
  dispatchDetachPaneToNewTab,
  dispatchMovePaneToTab,
  measureTabBarDropRects,
} from "./tab-bar-pane-drop.ts";
import { TabBarEmptyDropZone } from "./TabBarEmptyDropZone.tsx";
import { TabCapsule } from "./TabCapsule.tsx";

export interface TabBarActionOverrides {
  readonly onSelectTab?: (tabId: string) => void;
  readonly onCloseTab?: (tabId: string) => void;
  readonly onRenameTab?: (tabId: string, nextName: string) => Promise<void> | void;
  readonly onMoveTab?: (tabId: string, index: number) => void;
  readonly onCreateTerminal?: () => void;
  readonly onToggleScratch?: () => void;
  readonly onCreateAgent?: (preset: AgentPresetId) => void;
  readonly onCreateSpace?: () => void;
  readonly onNewWorktree?: () => void;
  readonly onOpenWorktree?: () => void;
  readonly onDropPaneToTab?: (payload: PaneDragPayload, targetTabId: string) => void;
  readonly onDetachPaneToNewTab?: (payload: PaneDragPayload) => void;
  readonly getAgentAvailability?: () => Promise<AgentAvailabilityVm>;
}

export interface TabBarProps {
  /** Fine-grained TabBar projection slice from `SigoProjection.tabBar()`. */
  readonly tabBar?: Accessor<TabBarSliceVm>;
  /** Legacy fallback snapshot when `tabBar` slice is not passed. */
  readonly layout?: Accessor<LayoutShellSnapshot>;
  /** Scratch terminal state for showing the running indicator in the Create menu. */
  readonly scratch?: Accessor<ScratchSnapshot>;
  readonly onOpenNewTerminal?: () => void;
  /** Optional explicit strip width override (used by fixtures and tests). */
  readonly stripWidthOverride?: Accessor<number>;
  /** Optional action overrides (used by fixtures and tests). */
  readonly actions?: TabBarActionOverrides;
  /** Skips OS popup in deterministic headless tests while still recording the menu probe model. */
  readonly skipNativePopup?: boolean;
}

const CREATE_BUTTON_RESERVED_WIDTH = 36;

/**
 * Full native capsule TabBar and native macOS `NSMenu` Create menu (`DeskShell.dc.html`,
 * Decisions 0084 & 0156, `DP-063`, `DU-006`, `SIGO-1107`).
 *
 * - Consumes `SigoProjection.tabBar()` for canonical `herdr-client` `tab_label` names, icons,
 *   and Inbox-sourced agent states with zero unrelated re-renders on tab switches.
 * - Compresses tabs from `220px` down to `120px`, then scrolls horizontally with `24px` fading
 *   edges (`smoothWheel`) while keeping the active tab revealed.
 * - Opens native `NSMenu` via `popupMenu(...)` for both `+` Create and Tab right-click menus so
 *   menus float above Metal panes without altering pane dimensions or PTY rows/cols.
 */
export function TabBar(props: TabBarProps) {
  const measuredWidth = signal(0);
  const renamingTabId = signal<string | null>(null);
  const createBtnRef = signal<ViewRef | null>(null);
  const barRootRef = signal<ViewRef | null>(null);
  const tabCapsuleRefs = new Map<string, ViewRef>();

  const unregisterMeasurer = registerTabBarDropMeasurer(() =>
    measureTabBarDropRects(barRootRef(), tabCapsuleRefs),
  );
  cleanup(unregisterMeasurer);

  cleanup(
    registerComponentCommand("rename-tab", () => {
      const { activeTabId } = slice();
      if (!activeTabId) return false;
      renamingTabId.set(activeTabId);
      return true;
    }),
  );

  const slice = computed<TabBarSliceVm>(() => {
    if (props.tabBar) return props.tabBar();
    if (props.layout) return adaptLayoutToTabBarSlice(props.layout());
    return {
      environmentId: "local",
      spaceId: "",
      spaceName: "Space",
      activeTabId: "",
      viewerPresence: "",
      directoryFreshness: "fresh",
      tabs: [],
    };
  });

  const tabs = computed(() => slice().tabs);
  const spaceId = computed(() => slice().spaceId);
  const spaceName = computed(() => slice().spaceName || "Space");
  const scratchMenuState = computed(() => {
    const current = props.scratch?.();
    return current ? scratchMenuStateFromSnapshot(current) : undefined;
  });

  const availabilityCore = computed(() => {
    if (props.actions?.getAgentAvailability || !props.layout) return slice().environmentId;
    const layout = props.layout();
    return layout.connected ? layout.coreId : null;
  });
  const agentAvailability = createAgentAvailabilityCache(
    availabilityCore,
    () => props.actions?.getAgentAvailability?.() ?? SigoLayout.agentAvailability(),
  );

  const availableStripWidth = computed(() => {
    const raw = props.stripWidthOverride ? props.stripWidthOverride() : measuredWidth();
    if (raw <= 0) return 0;
    return Math.max(0, raw - CREATE_BUTTON_RESERVED_WIDTH);
  });

  const stripLayout = computed(() => computeTabStripLayout(tabs().length, availableStripWidth()));

  const handleSelectTab = (tabId: string) => {
    if (renamingTabId() && renamingTabId() !== tabId) {
      renamingTabId.set(null);
    }
    if (props.actions?.onSelectTab) {
      props.actions.onSelectTab(tabId);
      return;
    }
    void SigoLayout.dispatch(
      JSON.stringify({
        type: "selectTab",
        ...(spaceId() ? { spaceId: spaceId() } : {}),
        tabId,
      }),
    ).catch(() => {
      // Non-fatal when local core is disconnected.
    });
  };

  const handleCloseTab = (tabId: string) => {
    if (renamingTabId() === tabId) {
      renamingTabId.set(null);
    }
    if (props.actions?.onCloseTab) {
      props.actions.onCloseTab(tabId);
      return;
    }
    void SigoLayout.dispatch(
      JSON.stringify({
        type: "closeTab",
        ...(spaceId() ? { spaceId: spaceId() } : {}),
        tabId,
        disposition: "keep",
      }),
    ).catch(() => {
      // Non-fatal when local core is disconnected.
    });
  };

  const handleMoveTab = (tabId: string, index: number) => {
    if (props.actions?.onMoveTab) {
      props.actions.onMoveTab(tabId, index);
      return;
    }
    void SigoLayout.dispatch(
      JSON.stringify({
        type: "moveTab",
        ...(spaceId() ? { spaceId: spaceId() } : {}),
        tabId,
        index,
      }),
    ).catch(() => {
      // Non-fatal when local core is disconnected.
    });
  };

  const handleCommitRename = async (tabId: string, rawName: string) => {
    if (renamingTabId() !== tabId) return;
    const trimmed = rawName.trim();
    renamingTabId.set(null);
    const existing = tabs().find((item) => item.id === tabId);
    if (
      !existing ||
      trimmed.length === 0 ||
      trimmed === (existing.explicitName ?? existing.title)
    ) {
      return;
    }

    try {
      if (props.actions?.onRenameTab) {
        await props.actions.onRenameTab(tabId, trimmed);
      } else {
        await SigoLayout.dispatch(
          JSON.stringify({
            type: "renameTab",
            ...(spaceId() ? { spaceId: spaceId() } : {}),
            tabId,
            name: trimmed,
          }),
        );
      }
    } catch (error: unknown) {
      if (isRemoteVersionConflict(error)) {
        toast({
          tone: "attention",
          title: "Tab rename cancelled",
          description: "The layout changed remotely. Try renaming again.",
        });
      }
    }
  };

  const handleDropReorder = (
    draggedTabId: string,
    targetTabId: string,
    dropX: number,
    targetWidth: number,
  ) => {
    const nextIndex = computeTabDropIndex(tabs(), draggedTabId, targetTabId, dropX, targetWidth);
    if (nextIndex !== null) {
      handleMoveTab(draggedTabId, nextIndex);
    }
  };

  const handleDropPaneToTab = (payload: PaneDragPayload, targetTabId: string) => {
    if (props.actions?.onDropPaneToTab) {
      props.actions.onDropPaneToTab(payload, targetTabId);
      return;
    }
    dispatchMovePaneToTab(payload, spaceId(), targetTabId);
  };

  const handleDetachPaneToNewTab = (payload: PaneDragPayload) => {
    if (props.actions?.onDetachPaneToNewTab) {
      props.actions.onDetachPaneToNewTab(payload);
      return;
    }
    dispatchDetachPaneToNewTab(payload, spaceId());
  };

  const handleTabContextMenu = (tabId: string, at?: { x: number; y: number }) => {
    const currentTabs = tabs();
    const tabIndex = currentTabs.findIndex((item) => item.id === tabId);
    if (tabIndex < 0) return;

    const entries = buildTabContextMenuEntries({
      tabIndex,
      tabCount: currentTabs.length,
      onRename: () => {
        renamingTabId.set(tabId);
      },
      onMoveToIndex: (index) => {
        handleMoveTab(tabId, index);
      },
      onClose: () => {
        handleCloseTab(tabId);
      },
    });

    void popupMenu(entries, {
      menuId: "tab-context",
      ...(at ? { at } : {}),
      ...(props.skipNativePopup ? { skipNativePopup: true } : {}),
    });
  };

  const handleOpenCreateMenu = async () => {
    agentAvailability.refresh();

    let anchorPoint: { x: number; y: number } | undefined;
    try {
      const measured = await createBtnRef()?.measure();
      if (measured) {
        anchorPoint = {
          x: measured.pagePosition.x,
          y: measured.pagePosition.y + measured.bounds.size.height + 4,
        };
      }
    } catch {
      // Fall back to current pointer location when measurement is unavailable.
    }

    const entries = buildCreateMenuEntries({
      availability: agentAvailability.snapshot(),
      ...(scratchMenuState() ? { scratch: scratchMenuState()! } : {}),
      ...(props.onOpenNewTerminal ? { onOpenNewTerminal: props.onOpenNewTerminal } : {}),
      onCreateTerminal: () => {
        if (props.actions?.onCreateTerminal) {
          props.actions.onCreateTerminal();
          return;
        }
        void SigoLayout.dispatch(
          JSON.stringify({
            type: "createTab",
            ...(spaceId() ? { spaceId: spaceId() } : {}),
          }),
        ).catch(() => {
          // Non-fatal when local core is disconnected.
        });
      },
      onToggleScratch: () => {
        if (props.actions?.onToggleScratch) {
          props.actions.onToggleScratch();
          return;
        }
        void SigoScratch.toggle().catch(() => {
          // Non-fatal when local core is disconnected.
        });
      },
      onCreateAgent: (preset) => {
        if (props.actions?.onCreateAgent) {
          props.actions.onCreateAgent(preset);
          return;
        }
        void SigoLayout.dispatch(JSON.stringify({ type: "createAgentTab", preset })).catch(() => {
          // Non-fatal when local core is disconnected.
        });
      },
      onCreateSpace: () => {
        if (props.actions?.onCreateSpace) {
          props.actions.onCreateSpace();
          return;
        }
        void SigoLayout.dispatch(JSON.stringify({ type: "createSpace" })).catch(() => {
          // Non-fatal when local core is disconnected.
        });
      },
      onNewWorktree: () => {
        if (props.actions?.onNewWorktree) {
          props.actions.onNewWorktree();
          return;
        }
        void SigoLayout.dispatch(JSON.stringify({ type: "openWorktreePicker", mode: "new" })).catch(
          () => {
            // Non-fatal when local core is disconnected.
          },
        );
      },
      onOpenWorktree: () => {
        if (props.actions?.onOpenWorktree) {
          props.actions.onOpenWorktree();
          return;
        }
        void SigoLayout.dispatch(
          JSON.stringify({ type: "openWorktreePicker", mode: "open" }),
        ).catch(() => {
          // Non-fatal when local core is disconnected.
        });
      },
    });

    await popupMenu(entries, {
      menuId: "tab-create",
      ...(anchorPoint ? { at: anchorPoint } : {}),
      ...(props.skipNativePopup ? { skipNativePopup: true } : {}),
    });
  };

  return (
    <View
      ref={(el) => {
        barRootRef.set(el);
      }}
      testID="workbench-tabbar-root"
      class="flex-1 h-[32px] flex-row items-center gap-0.5 min-w-0 overflow-hidden"
      onLayout={(event) => {
        measuredWidth.set(event.bounds.size.width);
      }}
    >
      <Scroll
        testID="workbench-tabbar-scroll"
        horizontal
        fadingEdgeLength={TAB_FADING_EDGE_LENGTH}
        smoothWheel
        showsIndicators={false}
        class="h-[32px] min-w-0 shrink"
        contentClass="h-[32px] flex-row items-center"
      >
        <Tabs
          variant="capsule"
          orientation="horizontal"
          testID="workbench-tablist"
          accessibilityLabel={`${spaceName()} tabs`}
          class="h-[32px] flex-row items-center gap-0.5"
        >
          <Each of={tabs()} key={(tab) => tab.id}>
            {(tab) => (
              <TabCapsule
                tab={tab}
                spaceId={spaceId}
                stripLayout={stripLayout}
                renaming={() => renamingTabId() === tab().id}
                onSelect={handleSelectTab}
                onClose={handleCloseTab}
                onBeginRename={(tabId) => {
                  renamingTabId.set(tabId);
                }}
                onCommitRename={handleCommitRename}
                onCancelRename={() => {
                  renamingTabId.set(null);
                }}
                onContextMenu={handleTabContextMenu}
                onDropReorder={handleDropReorder}
                onDropPaneToTab={handleDropPaneToTab}
                onRegisterCapsuleRef={(tabId, ref) => {
                  if (ref) {
                    tabCapsuleRefs.set(tabId, ref);
                  } else {
                    tabCapsuleRefs.delete(tabId);
                  }
                }}
              />
            )}
          </Each>
        </Tabs>
      </Scroll>

      <View
        ref={(el) => {
          createBtnRef.set(el);
        }}
        class="shrink-0"
      >
        <IconButton
          testID="workbench-create-menu-button"
          icon="plus"
          size="md"
          variant="ghost"
          accessibilityLabel="Create"
          class="rounded-(--radius-capsule)"
          onPress={() => {
            void handleOpenCreateMenu();
          }}
        />
      </View>

      <TabBarEmptyDropZone spaceId={spaceId} onDetachPane={handleDetachPaneToNewTab} />
    </View>
  );
}
