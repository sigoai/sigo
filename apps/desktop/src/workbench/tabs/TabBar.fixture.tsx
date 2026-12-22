import { mount, signal, Storage, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import type {
  AgentAvailabilityVm,
  ScratchSnapshot,
  TabBarSliceVm,
  TabItemSliceVm,
} from "sigo-native";

import { DesktopShell } from "../../DesktopShell.tsx";
import {
  makeFixtureScratchSnapshot,
  makeFixtureComputerSnapshot,
  makeFixtureLayoutSnapshot,
  makeFixtureShellSnapshot,
  makeFixtureSidebarInbox,
  makeFixtureSidebarSpaces,
  makeFixtureWebSurface,
  makeFixtureWindowChrome,
} from "../../shell/fixture-snapshots.ts";
import { Button, getLastPopupMenuSnapshot, selectLastPopupMenuItem } from "../../ui/index.ts";
import { CollapsedSpaceChip } from "./CollapsedSpaceChip.tsx";
import { ScratchMenuControls, summarizeLastMenu } from "./TabBar.fixture.parts.tsx";
import { TabBar } from "./TabBar.tsx";
import { TitleBarHints } from "./TitleBarHints.tsx";

/**
 * Interactive & screenshot fixture for `TabBar`, `CollapsedSpaceChip`, `TitleBarHints`,
 * and native Create menu (`DeskShell.dc.html`, `SIGO-1107`).
 */
export const FIXTURE_BOARD = "DeskShell";
export const FIXTURE_WINDOW_ID = "fixture";
export const FIXTURE_SIZE = { width: 1440, height: 900 } as const;
export const FIXTURE_THEMES = ["dark", "light"] as const;
export const FIXTURE_STATES = [
  { platform: "desktop", tabCreateOpen: "false" },
  { platform: "desktop", tabCreateOpen: "true" },
] as const;

interface FixtureBootState {
  readonly theme: "dark" | "light";
  readonly interactive: boolean;
}

async function readBootState(): Promise<FixtureBootState> {
  try {
    const rawState = await Storage.getItem("sigo_fixture_state");
    const rawTheme = await Storage.getItem("sigo_fixture_theme");
    return {
      theme: rawTheme === "light" ? "light" : "dark",
      interactive: !rawState,
    };
  } catch {
    // Fall back to default interactive fixture state when storage is absent or malformed.
    return { theme: "dark", interactive: true };
  }
}

function makeTab(
  id: string,
  title: string,
  active: boolean,
  programKey: string | null,
  programName: string,
  isAgent: boolean,
  agentState: string | null,
): TabItemSliceVm {
  return {
    id,
    title,
    explicitName: null,
    paneCount: 1,
    active,
    zoomed: false,
    available: true,
    programKey,
    programName,
    isAgent,
    agentState,
  };
}

function withActiveTab(tabs: readonly TabItemSliceVm[], activeId: string): TabItemSliceVm[] {
  const next: TabItemSliceVm[] = [];
  for (const tab of tabs) {
    const nextActive = tab.id === activeId;
    if (tab.active === nextActive) {
      next.push(tab);
      continue;
    }
    next.push({
      id: tab.id,
      title: tab.title,
      explicitName: tab.explicitName ?? null,
      paneCount: tab.paneCount,
      active: nextActive,
      zoomed: tab.zoomed,
      available: tab.available,
      programKey: tab.programKey ?? null,
      programName: tab.programName ?? null,
      isAgent: tab.isAgent,
      agentState: tab.agentState ?? null,
    });
  }
  return next;
}

function withRenamedTab(
  tabs: readonly TabItemSliceVm[],
  tabId: string,
  nextName: string,
): TabItemSliceVm[] {
  const next: TabItemSliceVm[] = [];
  for (const tab of tabs) {
    next.push({
      id: tab.id,
      title: tab.id === tabId ? nextName : tab.title,
      explicitName: tab.id === tabId ? nextName : (tab.explicitName ?? null),
      paneCount: tab.paneCount,
      active: tab.active,
      zoomed: tab.zoomed,
      available: tab.available,
      programKey: tab.programKey ?? null,
      programName: tab.programName ?? null,
      isAgent: tab.isAgent,
      agentState: tab.agentState ?? null,
    });
  }
  return next;
}

const boot = await readBootState();

const INITIAL_TABS: TabItemSliceVm[] = [
  makeTab("tab-1", "SIGO-13 wrap-up", true, "claude", "Claude Code", true, "Needs you"),
  makeTab("tab-2", "Desktop white-screen check", false, "claude", "Claude Code", true, "Needs you"),
  makeTab("tab-3", "Review MR 769", false, "antigravity", "Antigravity", true, "In progress"),
  makeTab("tab-4", "zsh", false, null, "zsh", false, "Idle"),
];

const tabBarState = signal<TabBarSliceVm>({
  environmentId: "local",
  spaceId: "space-1",
  spaceName: "sigo",
  activeTabId: "tab-1",
  viewerPresence: "iPhone is observing",
  directoryFreshness: "fresh",
  tabs: INITIAL_TABS,
});

const availabilityState = signal<AgentAvailabilityVm>({
  claude: "available",
  codex: "missing",
  opencode: "available",
  antigravity: "missing",
});
let finishAgentDiscovery: (() => void) | undefined;
const availabilityGate = new Promise<void>((resolve) => {
  if (boot.interactive) finishAgentDiscovery = resolve;
  else resolve();
});

const scratchState = signal<ScratchSnapshot>(
  makeFixtureScratchSnapshot({
    open: false,
    phase: "hidden",
    paneId: "",
    terminalId: "scratch-live-1",
    root: "/Users/dev/sigo",
    name: "sigo",
    heading: "Scratch · sigo",
    focusTarget: "main-pane",
    pasteMenuEnabled: false,
    searchCommandEnabled: false,
    foregroundBusy: false,
    canOpen: true,
    disabledReason: "",
  }),
);

const stripWidthOverride = signal(720);
const simulateRenameConflict = signal(false);
const lastActionLog = signal("idle");
const lastMenuSummary = signal("");
const windowChrome = signal({
  ...makeFixtureWindowChrome(boot.theme),
  activeSpaceName: "sigo",
  viewerPresence: "iPhone is observing",
});
const sidebarSpaces = signal(makeFixtureSidebarSpaces());
const sidebarInbox = signal(makeFixtureSidebarInbox());
const shellSnap = signal(makeFixtureShellSnapshot(true));
const layoutSnap = signal(makeFixtureLayoutSnapshot(boot.theme, false, false, true));
const computerSnap = signal(makeFixtureComputerSnapshot("connected"));
const webSurfaceSnap = signal(makeFixtureWebSurface(boot.theme));

function selectTab(tabId: string) {
  const prev = tabBarState();
  tabBarState.set({ ...prev, activeTabId: tabId, tabs: withActiveTab(prev.tabs, tabId) });
  lastActionLog.set(`select:${tabId}`);
}

function closeTab(tabId: string) {
  const prev = tabBarState();
  const remaining = prev.tabs.filter((tab) => tab.id !== tabId);
  const nextActiveId = prev.activeTabId === tabId ? (remaining[0]?.id ?? "") : prev.activeTabId;
  tabBarState.set({
    ...prev,
    activeTabId: nextActiveId,
    tabs: withActiveTab(remaining, nextActiveId),
  });
  lastActionLog.set(`close:${tabId}`);
}

function moveTab(tabId: string, targetIndex: number) {
  const prev = tabBarState();
  const fromIndex = prev.tabs.findIndex((tab) => tab.id === tabId);
  if (fromIndex < 0) return;
  const copy = [...prev.tabs];
  const [moved] = copy.splice(fromIndex, 1);
  if (!moved) return;
  const clamped = Math.max(0, Math.min(copy.length, targetIndex));
  copy.splice(clamped, 0, moved);
  tabBarState.set({ ...prev, tabs: copy });
  lastActionLog.set(`move:${tabId}:${clamped}`);
}

async function renameTab(tabId: string, nextName: string) {
  if (simulateRenameConflict()) {
    throw new Error("layout version conflict: stale revision");
  }
  const prev = tabBarState();
  tabBarState.set({ ...prev, tabs: withRenamedTab(prev.tabs, tabId, nextName) });
  lastActionLog.set(`renameTab:${tabId}:${nextName}`);
}

async function renameSpace(_spaceId: string, nextName: string) {
  if (simulateRenameConflict()) {
    throw new Error("layout version conflict: stale revision");
  }
  tabBarState.set({ ...tabBarState(), spaceName: nextName });
  windowChrome.set({ ...windowChrome(), activeSpaceName: nextName });
  lastActionLog.set(`renameSpace:${nextName}`);
}

function recordLastMenuSummary() {
  const menuId = getLastPopupMenuSnapshot().menuId ?? "";
  lastMenuSummary.set(`${menuId}=>${summarizeLastMenu()}`);
}

mount(() => (
  <Window
    id={FIXTURE_WINDOW_ID}
    title="Sigo"
    titleBar={{ style: "hidden", height: 44, controlsOffset: { x: 18, y: 15 } }}
    defaultSize={{ width: 1440, height: 900 }}
  >
    {() => (
      <View class="relative flex-1 bg-surface-ground">
        <DesktopShell
          snapshot={shellSnap}
          windowChrome={windowChrome}
          sidebarSpaces={sidebarSpaces}
          sidebarInbox={sidebarInbox}
          tabBar={tabBarState}
          layout={layoutSnap}
          computerSnapshot={computerSnap}
          scratch={scratchState}
          webSurface={webSurfaceSnap}
          windowWidth={() => 1440}
          fullScreen={() => false}
          slots={{
            titleBar: {
              leading: () => (
                <CollapsedSpaceChip
                  spaceId={() => tabBarState().spaceId}
                  spaceName={() => tabBarState().spaceName}
                  onRenameSpace={renameSpace}
                  skipNativePopup={boot.interactive}
                />
              ),
              tabs: () => (
                <TabBar
                  tabBar={tabBarState}
                  scratch={scratchState}
                  stripWidthOverride={stripWidthOverride}
                  skipNativePopup={boot.interactive}
                  actions={{
                    onSelectTab: selectTab,
                    onCloseTab: closeTab,
                    onMoveTab: moveTab,
                    onRenameTab: renameTab,
                    onCreateTerminal: () => lastActionLog.set("create:terminal"),
                    onToggleScratch: () => lastActionLog.set("create:scratch"),
                    onCreateAgent: (preset) => lastActionLog.set(`create:agent:${preset}`),
                    onCreateSpace: () => lastActionLog.set("create:space"),
                    onNewWorktree: () => lastActionLog.set("create:new-worktree"),
                    onOpenWorktree: () => lastActionLog.set("create:open-worktree"),
                    getAgentAvailability: async () => {
                      await availabilityGate;
                      return availabilityState();
                    },
                  }}
                />
              ),
              trailing: () => (
                <TitleBarHints
                  viewerPresence={() => tabBarState().viewerPresence}
                  directoryFreshness={() => tabBarState().directoryFreshness}
                />
              ),
            },
            mainStage: {
              workbench: () => (
                <View
                  testID="tabbar-fixture-pane-stage"
                  class="flex-1 p-4 bg-surface-pane rounded-(--radius-card) corner-squircle"
                >
                  <Text testID="tabbar-pane-dimensions" class="text-(--text-body-sm) text-fg-muted">
                    Pane stage: 960x760
                  </Text>
                </View>
              ),
            },
          }}
        />

        {boot.interactive ? (
          <View
            testID="tabbar-fixture-controls"
            class="absolute right-3 bottom-3 z-50 flex-col gap-1.5 p-2 bg-surface-popover border border-line-hair rounded-(--radius-row)"
          >
            <Text testID="tabbar-last-action" class="text-(--text-caption) text-fg-muted">
              {() => lastActionLog()}
            </Text>
            <Text testID="tabbar-last-menu" class="text-(--text-caption) text-fg-subtle">
              {() => lastMenuSummary()}
            </Text>
            <View class="flex-row flex-wrap gap-1">
              <Button
                testID="btn-finish-agent-discovery"
                size="sm"
                variant="secondary"
                label="Finish discovery"
                onPress={() => finishAgentDiscovery?.()}
              />
              <Button
                testID="btn-select-menu-terminal"
                size="sm"
                variant="secondary"
                label="Pick Terminal"
                onPress={() => {
                  selectLastPopupMenuItem("create-terminal");
                }}
              />
              <Button
                testID="btn-read-menu-probe"
                size="sm"
                variant="secondary"
                label="Read menu"
                onPress={recordLastMenuSummary}
              />
              <Button
                testID="btn-select-menu-claude"
                size="sm"
                variant="secondary"
                label="Pick Claude"
                onPress={() => {
                  selectLastPopupMenuItem("create-agent-claude");
                }}
              />
              <Button
                testID="btn-select-menu-codex"
                size="sm"
                variant="secondary"
                label="Pick Codex"
                onPress={() => {
                  const ok = selectLastPopupMenuItem("create-agent-codex");
                  lastActionLog.set(ok ? "codex-selected" : "codex-disabled");
                }}
              />
              <Button
                testID="btn-toggle-syncing"
                size="sm"
                variant="secondary"
                label="Syncing"
                onPress={() => {
                  const prev = tabBarState();
                  tabBarState.set({
                    ...prev,
                    directoryFreshness: prev.directoryFreshness === "syncing" ? "fresh" : "syncing",
                  });
                }}
              />
              <Button
                testID="btn-overflow-tabs"
                size="sm"
                variant="secondary"
                label="Overflow 8"
                onPress={() => {
                  stripWidthOverride.set(520);
                  const prev = tabBarState();
                  const extra: TabItemSliceVm[] = [5, 6, 7, 8].map((n) =>
                    makeTab(
                      `tab-${n}`,
                      `agent-task-${n}`,
                      false,
                      "claude",
                      "Claude Code",
                      true,
                      n === 6 ? "In progress" : "Done",
                    ),
                  );
                  tabBarState.set({ ...prev, tabs: [...INITIAL_TABS, ...extra] });
                }}
              />
              <ScratchMenuControls scratch={scratchState} />
            </View>
          </View>
        ) : null}
      </View>
    )}
  </Window>
));
