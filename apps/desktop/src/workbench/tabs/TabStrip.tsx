import {
  type Accessor,
  cleanup,
  computed,
  effect,
  type JSX,
  type Point,
  reduceMotion,
  signal,
  View,
  type ViewRef,
} from "nsh";
import { Tabs as NshTabs } from "nsh/base";
import type {
  LayoutShellSnapshot,
  ScratchSnapshot,
  SidebarInboxSliceVm,
  TabBarSliceVm,
} from "sigo-native";

import { type FilesView, FilesViewButtons } from "../../files/index.ts";
import { sameTerminal } from "../../shell/terminal-ref.ts";
import {
  registerComponentCommand,
  runComponentCommand,
  tabKeyAt,
  type TabKeys,
} from "../../shortcuts/index.ts";
import { markRows } from "../../sidebar/sidebar-agent-menus.ts";
import {
  IconButton,
  popupMenu,
  type DesktopMenuEntry,
  Scroll,
  TabLight,
  toast,
  Tooltip,
} from "../../ui/index.ts";
import { isRemoteVersionConflictError } from "../drag/index.ts";
import { createAgentAvailabilityCache } from "./agent-availability-cache.ts";
import { AllPanesButton } from "./AllPanesButton.tsx";
import { StripTab, type TabFrame } from "./StripTab.tsx";
import {
  nativeTabStripActions,
  startIntent,
  type TabIntent,
  type TabStripActions,
} from "./tab-strip-actions.ts";
import { createMenu, tabMenu } from "./tab-strip-menus.ts";
import { layoutTabStrip, TAB_FADE_EDGE, tabDropIndex } from "./tab-strip-model.ts";

/** Files of the Space in front, a card beside the panes. */
export interface StripFiles {
  /** The view that is open, or null while the card is closed. */
  readonly view: Accessor<FilesView | null>;
  /** Files that differ from the last commit, while the card is open: a closed one is not kept up. */
  readonly changedFiles: Accessor<number>;
  /** Shows a view, or closes the card when it is open already. */
  readonly press: (view: FilesView) => void;
  readonly showChanges: () => void;
  readonly changes: Accessor<{ readonly added: number; readonly removed: number } | null>;
}

export interface TabStripProps {
  readonly tabBar: Accessor<TabBarSliceVm>;
  /** Room for the window controls and the sidebar button at the left. 0 beside the open sidebar. */
  readonly leadInset: Accessor<number>;
  /** Tells the computer the agents are looked up on; the Space's own when it is not given. */
  readonly layout?: Accessor<LayoutShellSnapshot>;
  readonly scratch?: Accessor<ScratchSnapshot>;
  /** What is known about the agents in the tabs, for their menus. */
  readonly inbox?: Accessor<SidebarInboxSliceVm>;
  /** Files of the Space. No buttons without it. */
  readonly files?: StripFiles;
  /** The keys of the tabs while Command is held, else null. */
  readonly keys?: Accessor<TabKeys | null>;
  readonly onOpenNewTerminal: () => void;
  /** Replaces the native controllers, for tests and fixtures. */
  readonly actions?: TabStripActions;
  /** Records a menu without opening it, for tests. */
  readonly skipNativePopup?: boolean;
}

/** Left of the first tab beside the open sidebar. */
const OPEN_SIDEBAR_INSET = 14;

/**
 * The tabs of the Space in front (`DeskShell.dc.html`, decision 0179, rules M16 and M17): one tab
 * is one page of panes. It lies on the ground above the cards, and its empty part moves the window.
 */
export function TabStrip(props: TabStripProps): JSX.Element {
  const actions = props.actions ?? nativeTabStripActions;
  const width = signal(0);
  const frames = signal<Readonly<Record<string, TabFrame>>>({});
  const renamingId = signal<string | null>(null);
  const createRef = signal<ViewRef | null>(null);
  const slotRefs = new Map<string, ViewRef>();

  const tabs = computed(() => props.tabBar().tabs);
  const spaceId = computed(() => props.tabBar().spaceId);
  const shortcutKey = (tabId: string) => {
    const keys = props.keys?.();
    if (!keys) return null;
    const index = tabs().findIndex((tab) => tab.id === tabId);
    return tabKeyAt(keys, index, tabs().length);
  };
  const spaceName = computed(() => props.tabBar().spaceName);
  const inset = computed(() => props.leadInset() || OPEN_SIDEBAR_INSET);
  // Before the first layout nobody knows the room.
  const room = computed(() => (width() > 0 ? width() - inset() : Number.POSITIVE_INFINITY));
  const layout = computed(() => layoutTabStrip(tabs().length, room(), Boolean(props.files)));
  const overflowing = computed(() => layout().overflowing);
  const trackStyle = computed(() => {
    const maxWidth = layout().trackMaxWidth;
    return maxWidth !== undefined ? { maxWidth } : {};
  });
  const activeTabId = computed(() => tabs().find((tab) => tab.active)?.id ?? null);
  const light = computed(() => {
    const front = activeTabId();
    return front ? frames()[front] : undefined;
  });

  // Smoothly scroll the newly active tab into view when the horizontal track overflows.
  effect(() => {
    const id = activeTabId();
    if (!id || !overflowing()) return;
    slotRefs.get(id)?.reveal({ horizontal: "nearest", animated: !reduceMotion() });
  });

  const availability = createAgentAvailabilityCache(
    computed(() => {
      const layout = props.layout?.();
      if (!layout) return props.tabBar().environmentId;
      return layout.connected ? layout.coreId : null;
    }),
    actions.agentAvailability,
  );

  const inSpace = () => (spaceId() ? { spaceId: spaceId() } : {});
  const run = (intent: TabIntent) => {
    void actions.dispatch(intent).catch(() => {
      // Non-fatal when the core is disconnected: the window says so itself.
    });
  };
  const select = (tabId: string) => run({ type: "selectTab", ...inSpace(), tabId });
  const close = (tabId: string) => run({ type: "closeTab", ...inSpace(), tabId });
  const move = (tabId: string, index: number) =>
    run({ type: "moveTab", ...inSpace(), tabId, index });

  const rename = (tabId: string, draft: string) => {
    // Enter and Escape close the field, which then loses the focus and reports it once more.
    if (renamingId() !== tabId) return;
    renamingId.set(null);
    const tab = tabs().find((item) => item.id === tabId);
    const name = draft.trim();
    if (!tab || !name || name === (tab.explicitName ?? tab.title)) return;
    actions.dispatch({ type: "renameTab", ...inSpace(), tabId, name }).catch((error: unknown) => {
      if (!isRemoteVersionConflictError(error)) return;
      toast({
        tone: "attention",
        title: "Tab rename cancelled",
        description: "The layout changed remotely. Try renaming again.",
      });
    });
  };

  cleanup(
    registerComponentCommand("rename-tab", () => {
      const front = tabs().find((tab) => tab.active);
      if (!front) return false;
      renamingId.set(front.id);
      return true;
    }),
  );

  const openMenu = (menuId: string, entries: readonly DesktopMenuEntry[], at?: Point) => {
    void popupMenu(entries, {
      menuId,
      ...(at && { at }),
      ...(props.skipNativePopup && { skipNativePopup: true }),
    });
  };
  const openBelow = async (
    button: ViewRef | null,
    menuId: string,
    entries: readonly DesktopMenuEntry[],
  ) => {
    // Without a measure the menu opens at the pointer.
    const at = await button?.measure().catch(() => null);
    openMenu(
      menuId,
      entries,
      at ? { x: at.pagePosition.x, y: at.pagePosition.y + at.bounds.size.height + 4 } : undefined,
    );
  };
  const openTabMenu = (tabId: string, at: Point) => {
    const index = tabs().findIndex((tab) => tab.id === tabId);
    if (index < 0) return;
    const tab = tabs()[index];
    const { environmentId, coreId } = props.tabBar();
    const terminalId = tab?.terminalIds[0] ?? "";
    const terminal = { environmentId, coreId, terminalId };
    const entry = props
      .inbox?.()
      .entries.find(({ target }) => target.kind === "terminal" && sameTerminal(target, terminal));
    const agent = tab?.program.isAgent
      ? entry
        ? markRows({ target: entry.target, entry }, actions)
        : []
      : null;
    const entries = tabMenu(index, tabs().length, agent, {
      rename: () => renamingId.set(tabId),
      move: (to) => move(tabId, to),
      close: () => close(tabId),
    });
    openMenu("tab", entries, at);
  };
  const openCreateMenu = () => {
    availability.refresh();
    const entries = createMenu(availability.snapshot(), props.scratch?.(), {
      start: (what) => run(startIntent(spaceId(), what)),
      newTerminal: props.onOpenNewTerminal,
      toggleScratch: () => {
        void actions.toggleScratch().catch(() => {
          // Scratch says itself why it could not open.
        });
      },
      pickWorktree: (mode) => run({ type: "openWorktreePicker", mode }),
    });
    void openBelow(createRef(), "tab-create", entries);
  };

  return (
    <View
      testID="tab-strip"
      class="relative h-11 shrink-0 flex-row items-center gap-1 select-none"
      style={{ paddingLeft: inset() }}
      desktop={{ windowDrag: true }}
      onLayout={({ bounds }) => width.set(bounds.size.width)}
    >
      <Scroll
        testID="tab-scroll"
        horizontal
        scrollbar={false}
        fadingEdgeLength={overflowing() ? TAB_FADE_EDGE : 0}
        class="h-full min-w-0 shrink"
        contentClass="h-full flex-row items-center"
        style={trackStyle()}
      >
        <View class="relative h-full flex-row items-center">
          {() => {
            const frame = light();
            return frame ? <TabLight x={frame.x} width={frame.width} /> : null;
          }}
          <NshTabs
            testID="tab-list"
            orientation="horizontal"
            class="h-full flex-row items-center gap-0.5"
            accessibilityLabel={`Tabs of ${spaceName()}`}
          >
            <Each of={tabs()} key={(tab) => tab.id}>
              {(tab) => (
                <StripTab
                  tab={tab}
                  spaceId={spaceId}
                  minWidth={() => layout().tabMinWidth}
                  maxWidth={() => layout().tabMaxWidth}
                  renaming={() => renamingId() === tab().id}
                  shortcutKey={() => shortcutKey(tab().id)}
                  slotRef={(view) => {
                    if (view) slotRefs.set(tab().id, view);
                    else slotRefs.delete(tab().id);
                  }}
                  onSelect={() => select(tab().id)}
                  onClose={() => close(tab().id)}
                  onStartRename={() => renamingId.set(tab().id)}
                  onRename={(name) => rename(tab().id, name)}
                  onCancelRename={() => renamingId.set(null)}
                  onMenu={(at) => openTabMenu(tab().id, at)}
                  onDropTab={(draggedId, after) => {
                    const index = tabDropIndex(tabs(), draggedId, tab().id, after);
                    if (index !== null) move(draggedId, index);
                  }}
                  frame={() => frames()[tab().id]}
                  onFrame={(frame) => frames.set({ ...frames(), [tab().id]: frame })}
                />
              )}
            </Each>
          </NshTabs>
        </View>
      </Scroll>
      <View class="shrink-0 flex-row items-center gap-1" desktop={{ windowDrag: false }}>
        {() =>
          overflowing() ? (
            <AllPanesButton tabs={tabs} onPress={() => runComponentCommand("show-all-panes")} />
          ) : null
        }
        <View ref={(view) => createRef.set(view)}>
          <IconButton
            testID="tab-create"
            icon="plus"
            iconSize="md"
            tone="subtle"
            accessibilityLabel={`New in ${spaceName()}`}
            tooltip={<Tooltip placement="bottom">{`New in ${spaceName()} ⌘T`}</Tooltip>}
            onPress={openCreateMenu}
          />
        </View>
      </View>
      <View class="flex-1 h-full min-w-0" />
      {() => {
        const { files } = props;
        return files ? (
          <FilesViewButtons
            view={files.view}
            changedFiles={files.changedFiles}
            words={() => layout().words}
            onPress={files.press}
          />
        ) : null;
      }}
    </View>
  );
}
