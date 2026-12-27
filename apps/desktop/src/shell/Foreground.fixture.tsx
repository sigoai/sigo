import { mount, signal, Text, View } from "nsh";
import { Button } from "nsh/base";
import { Window } from "nsh/desktop";
import type {
  LayoutShellSnapshot,
  SidebarSpacesSliceVm,
  StagePaneRectVm,
  TabBarSliceVm,
} from "sigo-native";

import { DesktopShell } from "../DesktopShell.tsx";
import {
  fixtureShellSignals,
  makeFixtureComputerSnapshot,
  makeFixtureInboxEntry,
  makeFixtureLayoutSnapshot,
  makeFixtureShellSnapshot,
  makeFixtureSidebarChrome,
  makeFixtureSidebarInbox,
  makeFixtureSidebarSpaces,
  makeFixtureWebSurface,
  makeFixtureWindowChrome,
} from "./fixture-snapshots.ts";
import { makeFixtureTabBar } from "./fixture-tabs.ts";

/**
 * The whole shell at the size people use it (12 Spaces, 20 agents, 4 panes), to count the work of
 * bringing something else to the front.
 */
const CORE = "core-fixture";
const AGENTS = 20;
const SPACES = 12;
const PANES = [1, 2, 3, 4];

const shared = makeFixtureSidebarSpaces();
const spaces: SidebarSpacesSliceVm = {
  ...shared,
  computers: shared.computers.slice(0, 1).map((computer) =>
    Object.assign({}, computer, {
      spaces: computer.spaces.slice(0, 1).flatMap((space) =>
        Array.from({ length: SPACES }, (_, i) => ({
          ...space,
          spaceId: `space-${i + 1}`,
          displayName: `space ${i + 1}`,
          active: i === 0,
          folder: `/w/${i}`,
          checkoutPath: `/w/${i}`,
          terminals: Array.from({ length: i === 0 ? AGENTS : 0 }, (__, k) => ({
            coreId: CORE,
            terminalId: `t${k + 1}`,
            title: `Agent ${k + 1}`,
            givenName: null,
            programKey: "claude",
            isAgent: true,
            resting: false,
          })),
        })),
      ),
    }),
  ),
};
const inbox = makeFixtureSidebarInbox({
  entries: Array.from({ length: AGENTS }, (_, k) =>
    makeFixtureInboxEntry({
      coreId: CORE,
      terminalId: `t${k + 1}`,
      title: `Agent ${k + 1}`,
      state: "Done",
      group: "Done",
      unread: false,
    }),
  ),
});

const idsOf = (tab: number) => PANES.map((n) => tab * PANES.length + n);
const stageOf = (tab: number, visible: boolean): StagePaneRectVm[] =>
  idsOf(tab).map((n, i) => ({
    paneId: `p${n}`,
    x: (i % 2) * 480,
    y: Math.floor(i / 2) * 380,
    width: 474,
    height: 374,
    visible,
    zoomed: false,
    alone: false,
  }));

const oneLayout = makeFixtureLayoutSnapshot("dark", false, true);
/** Tabs that were in front, which the native layout keeps mounted. */
const seen = new Set<number>();
function layoutOf(tab: number, focus: number): LayoutShellSnapshot {
  const ids = idsOf(tab);
  seen.add(tab);
  return {
    ...oneLayout,
    coreId: CORE,
    environmentId: "local",
    activeTabId: `tab-${tab + 1}`,
    focusedPaneId: `p${ids[focus]}`,
    panes: oneLayout.panes.slice(0, 1).flatMap((pane) =>
      ids.map((n, i) =>
        Object.assign({}, pane, {
          paneId: `p${n}`,
          terminalId: `t${n}`,
          title: `Agent ${n}`,
          focused: i === focus,
          solo: false,
        }),
      ),
    ),
    stagePanes: stageOf(tab, true),
    keptPanes: [...seen].filter((one) => one !== tab).flatMap((one) => stageOf(one, false)),
  };
}
const strip = makeFixtureTabBar(6);
const tabsOf = (tab: number): TabBarSliceVm => ({
  ...strip,
  coreId: CORE,
  tabs: strip.tabs.map((one, i) => Object.assign({}, one, { active: i === tab })),
});

const layout = signal(layoutOf(0, 0));
const tabBar = signal(tabsOf(0));
const shell = fixtureShellSignals(signal(makeFixtureShellSnapshot(false)));
const chrome = makeFixtureSidebarChrome();
const computer = makeFixtureComputerSnapshot();
const web = makeFixtureWebSurface("dark");
const windowChrome = makeFixtureWindowChrome("dark");

const bring = (tab: number, focus: number) => {
  layout.set(layoutOf(tab, focus));
  tabBar.set(tabsOf(tab));
};
const step = (testID: string, tab: number, focus: number) => (
  <Button testID={testID} onPress={() => bring(tab, focus)}>
    <Text>{testID}</Text>
  </Button>
);

mount(() => (
  <Window
    id="fixture"
    open
    title="Sigo foreground fixture"
    defaultSize={{ width: 1440, height: 900 }}
  >
    <View class="flex-1">
      <DesktopShell
        snapshot={shell}
        windowChrome={() => windowChrome}
        {...chrome}
        layout={layout}
        computerSnapshot={() => computer}
        webSurface={() => web}
        windowWidth={() => 1440}
        sidebarSpaces={() => spaces}
        sidebarInbox={() => inbox}
        tabBar={tabBar}
      />
      <View class="flex-row">
        {step("front-pane-1", 0, 0)}
        {step("front-pane-2", 0, 1)}
        {step("front-tab-2", 1, 0)}
      </View>
    </View>
  </Window>
));
