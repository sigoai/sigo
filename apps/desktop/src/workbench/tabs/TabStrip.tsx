import {
  type Accessor,
  cleanup,
  computed,
  type JSX,
  type Point,
  signal,
  Text,
  View,
  type ViewRef,
} from "nsh";
import { Button as NshButton, Tabs as NshTabs } from "nsh/base";
import type {
  LayoutShellSnapshot,
  ScratchSnapshot,
  SidebarInboxSliceVm,
  TabBarSliceVm,
} from "sigo-native";

import { sameTerminal } from "../../shell/terminal-ref.ts";
import { registerComponentCommand } from "../../shortcuts/index.ts";
import { endQuestion } from "../../sidebar/end-questions.ts";
import { markRows } from "../../sidebar/sidebar-agent-menus.ts";
import {
  askOnce,
  FoldTail,
  Icon,
  IconButton,
  popupMenu,
  type DesktopMenuEntry,
  TabLight,
  toast,
  Tooltip,
} from "../../ui/index.ts";
import { isRemoteVersionConflictError } from "../drag/index.ts";
import { createAgentAvailabilityCache } from "./agent-availability-cache.ts";
import { StripTab, type TabFrame } from "./StripTab.tsx";
import {
  nativeTabStripActions,
  startIntent,
  type TabIntent,
  type TabStripActions,
} from "./tab-strip-actions.ts";
import { createMenu, hiddenStates, moreTabsMenu, tabMenu } from "./tab-strip-menus.ts";
import { splitTabs, tabDropIndex } from "./tab-strip-model.ts";

/** Files of the Space in front, a card beside the panes. */
export interface StripFiles {
  readonly open: Accessor<boolean>;
  readonly toggle: () => void;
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
  /** Files of the Space. No button without it. */
  readonly files?: StripFiles;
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
  const listX = signal(0);
  const frames = signal<Readonly<Record<string, TabFrame>>>({});
  const renamingId = signal<string | null>(null);
  const moreRef = signal<ViewRef | null>(null);
  const createRef = signal<ViewRef | null>(null);

  const tabs = computed(() => props.tabBar().tabs);
  const spaceId = computed(() => props.tabBar().spaceId);
  const spaceName = computed(() => props.tabBar().spaceName);
  const inset = computed(() => props.leadInset() || OPEN_SIDEBAR_INSET);
  const split = computed(() =>
    // Before the first layout nobody knows the room.
    splitTabs(tabs(), width() > 0 ? width() - inset() : Number.POSITIVE_INFINITY),
  );
  const hidden = computed(() => hiddenStates(split().hidden));
  const light = computed(() => {
    const front = tabs().find((tab) => tab.active);
    return front && frames()[front.id];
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
  const close = (tabId: string) =>
    run({ type: "closeTab", ...inSpace(), tabId, disposition: "keep" });
  const end = (tabId: string) => {
    const tab = tabs().find((item) => item.id === tabId);
    if (!tab) return;
    const intent = { type: "closeTab", ...inSpace(), tabId, disposition: "end" } as const;
    // The tab goes with everything in it, not only with the agent it is named after.
    const what =
      tab.terminalIds.length > 1
        ? ({ noun: "terminal", count: tab.terminalIds.length } as const)
        : ({ noun: "agent", count: 1, name: tab.title } as const);
    askOnce(
      endQuestion(what, async () => {
        await actions.dispatch(intent).catch(() => {
          throw new Error("Could not end it. Check the computer and try again.");
        });
      }),
    );
  };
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
    const agent = tab?.isAgent
      ? entry
        ? markRows({ target: entry.target, entry }, actions)
        : []
      : null;
    const entries = tabMenu(index, tabs().length, agent, {
      rename: () => renamingId.set(tabId),
      move: (to) => move(tabId, to),
      close: () => close(tabId),
      end: () => end(tabId),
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
      {() => {
        const frame = light();
        return frame ? (
          <TabLight x={listX() + frame.x} width={frame.width} first={tabs()[0]?.active ?? false} />
        ) : null;
      }}
      <NshTabs
        testID="tab-list"
        orientation="horizontal"
        class="h-full min-w-0 shrink flex-row items-center gap-0.5"
        accessibilityLabel={`Tabs of ${spaceName()}`}
        onLayout={({ bounds }) => listX.set(bounds.origin.x)}
      >
        <Each of={split().shown} key={(tab) => tab.id}>
          {(tab) => (
            <StripTab
              tab={tab}
              spaceId={spaceId}
              keys={() => {
                const index = tabs().findIndex((item) => item.id === tab().id);
                return index >= 0 && index < 8 ? `⌘${index + 1}` : "";
              }}
              crowded={() => tabs().length > 3}
              renaming={() => renamingId() === tab().id}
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
      <View class="shrink-0 flex-row items-center gap-1" desktop={{ windowDrag: false }}>
        {() =>
          split().hidden.length > 0 ? (
            <View ref={(view) => moreRef.set(view)}>
              <NshButton
                testID="tab-more"
                class="h-7 px-2 flex-row items-center gap-[5px] rounded-(--radius-row) corner-squircle cursor-default hover:bg-fill-hover focus-visible:outline-2 focus-visible:outline-line-focus"
                accessibilityLabel={hidden().label}
                tooltip={<Tooltip placement="bottom">{hidden().label}</Tooltip>}
                hasPopup
                onPress={() =>
                  void openBelow(moreRef(), "tab-more", moreTabsMenu(split().hidden, select))
                }
              >
                {() =>
                  hidden().needs + hidden().working > 0 ? (
                    <FoldTail size="sm" needs={hidden().needs} working={hidden().working} />
                  ) : null
                }
                <Text class="text-(--text-label) font-medium tabular-nums text-fg-muted">
                  {split().hidden.length}
                </Text>
                <Icon name="chevron-down" size="xs" tone="muted" />
              </NshButton>
            </View>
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
          <View desktop={{ windowDrag: false }}>
            <IconButton
              testID="tab-files"
              icon="panel-right"
              iconSize="md"
              tone={files.open() ? "default" : "subtle"}
              accessibilityLabel="Files"
              tooltip={<Tooltip placement="bottom">{`Files of ${spaceName()} ⇧⌘E`}</Tooltip>}
              pressed={files.open()}
              {...(files.open() && { class: "bg-fill-selected" })}
              onPress={files.toggle}
            />
          </View>
        ) : null;
      }}
    </View>
  );
}
