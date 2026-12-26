import { mount, signal, Text, View } from "nsh";
import type {
  LayoutShellSnapshot,
  PaneChromeVm,
  StageDividerRectVm,
  StagePaneRectVm,
} from "sigo-native";

import { fixturePaneEditDefaults } from "../../shell/fixture-snapshots.ts";
import { HIDDEN_NOTICE } from "../chrome/notice-fixture-data.ts";
import { SplitTree } from "./SplitTree.tsx";

function makePane(id: string, visible: boolean, zoomed: boolean, solo: boolean): PaneChromeVm {
  return {
    paneId: id,
    terminalId: `term-${id}`,
    title: `Pane ${id}`,
    agentState: "Idle",
    controlState: "Controlled",
    cols: 80,
    rows: 24,
    visible,
    focused: id === "p1",
    zoomed,
    solo,
    exited: false,
    fitLocked: false,
  };
}

function makeLayout(
  panes: readonly PaneChromeVm[],
  stagePanes: readonly StagePaneRectVm[],
  stageDividers: readonly StageDividerRectVm[],
  zoomedPaneId = "",
): LayoutShellSnapshot {
  return {
    ...fixturePaneEditDefaults,
    connected: true,
    environmentId: "local",
    coreId: "core-fixture",
    version: 1,
    revision: 1,
    windowTitle: "Sigo",
    theme: "dark",
    fullScreen: false,
    sidebarToggleX: 84,
    searchIconX: 12,
    sidebarToggleAlignedWithSearch: false,
    activeSpaceId: "sp-1",
    activeTabId: "tb-1",
    focusedPaneId: "p1",
    zoomedPaneId,
    focusDirections: [],
    spaces: [{ id: "sp-1", name: "Main", folder: "/tmp", tabCount: 1, active: true }],
    tabs: [{ id: "tb-1", name: "Tab 1", paneCount: panes.length, available: true, active: true }],
    panes: [...panes],
    activeTreeJson: "",
    stagePanes: [...stagePanes],
    keptPanes: [],
    stageDividers: [...stageDividers],
    stageGap: 6,
    peek: {
      open: false,
      paneId: "",
      terminalId: "",
      title: "",
      parentTerminalId: "",
      parentTitle: "",
      agentState: "Idle",
      controlMode: "Observing",
      fitMode: "fitted",
      boardState: "observing",
      loading: false,
      exited: false,
      exitCode: 0,
      hasExitCode: false,
      cols: 80,
      rows: 24,
      menuOpen: false,
      depth: 0,
      helpers: [],
    },
    undoToast: HIDDEN_NOTICE,
    worktreePicker: {
      open: false,
      mode: "open",
      query: "",
      error: "",
      sourceCommonDir: "",
      sourceCheckout: "",
      entries: [],
    },
    closingTerminalIds: [],
    closedHistoryLen: 0,
    editWriteCount: 0,
    liveResizePresentCount: 0,
    lastCopiedTerminalId: "",
  };
}

const SINGLE_PANE = makeLayout(
  [makePane("p1", true, false, true)],
  [
    {
      paneId: "p1",
      x: 0,
      y: 0,
      width: 360,
      height: 300,
      visible: true,
      zoomed: false,
      alone: true,
    },
  ],
  [],
);

/** A Space without tabs. The shell shows a page of its own for it. */
const NO_PANES = makeLayout([], [], []);

const SPLIT_PANES = makeLayout(
  [makePane("p1", true, false, false), makePane("p2", true, false, false)],
  [
    {
      paneId: "p1",
      x: 0,
      y: 0,
      width: 177,
      height: 300,
      visible: true,
      zoomed: false,
      alone: false,
    },
    {
      paneId: "p2",
      x: 183,
      y: 0,
      width: 177,
      height: 300,
      visible: true,
      zoomed: false,
      alone: false,
    },
  ],
  [
    {
      splitId: "row-1",
      axis: "row",
      dividerIndex: 0,
      x: 177,
      y: 0,
      width: 6,
      height: 300,
      containerExtent: 354,
    },
  ],
);

const ZOOMED_P1 = makeLayout(
  [makePane("p1", true, true, false), makePane("p2", false, false, false)],
  [
    {
      paneId: "p1",
      x: 0,
      y: 0,
      width: 360,
      height: 300,
      visible: true,
      zoomed: true,
      alone: false,
    },
    {
      paneId: "p2",
      x: 183,
      y: 0,
      width: 177,
      height: 300,
      visible: false,
      zoomed: false,
      alone: false,
    },
  ],
  [],
  "p1",
);

const RESIZED_SPLIT = makeLayout(
  [makePane("p1", true, false, false), makePane("p2", true, false, false)],
  [
    {
      paneId: "p1",
      x: 0,
      y: 0,
      width: 220,
      height: 300,
      visible: true,
      zoomed: false,
      alone: false,
    },
    {
      paneId: "p2",
      x: 226,
      y: 0,
      width: 134,
      height: 300,
      visible: true,
      zoomed: false,
      alone: false,
    },
  ],
  [
    {
      splitId: "row-1",
      axis: "row",
      dividerIndex: 0,
      x: 220,
      y: 0,
      width: 6,
      height: 300,
      containerExtent: 354,
    },
  ],
);

/** Right was pressed until the right side reached its smallest size. */
const RESIZING: LayoutShellSnapshot = {
  ...RESIZED_SPLIT,
  paneResize: {
    paneId: "p1",
    dividers: [
      {
        splitId: "row-1",
        dividerIndex: 0,
        firstPercent: 88,
        secondPercent: 12,
        active: true,
        firstSmallest: false,
        secondSmallest: true,
      },
    ],
    stoppedId: 0,
    stoppedPaneId: "",
  },
};

function SplitTreeFixture() {
  const layout = signal<LayoutShellSnapshot>(SINGLE_PANE);
  const stageHidden = signal(false);
  const onePane = signal(false);

  return (
    <View testID="split-tree-fixture" class="flex-1 gap-2 p-2">
      <View class="flex-row flex-wrap gap-2">
        <View testID="btn-split" role="button" onPress={() => layout.set(SPLIT_PANES)}>
          <Text>Split</Text>
        </View>
        <View testID="btn-zoom" role="button" onPress={() => layout.set(ZOOMED_P1)}>
          <Text>Zoom</Text>
        </View>
        <View testID="btn-unzoom" role="button" onPress={() => layout.set(SPLIT_PANES)}>
          <Text>Unzoom</Text>
        </View>
        <View testID="btn-close-sibling" role="button" onPress={() => layout.set(SINGLE_PANE)}>
          <Text>Close Sibling</Text>
        </View>
        <View testID="btn-close-all" role="button" onPress={() => layout.set(NO_PANES)}>
          <Text>Close All</Text>
        </View>
        <View testID="btn-toggle-web" role="button" onPress={() => stageHidden.set(!stageHidden())}>
          <Text>Toggle Web</Text>
        </View>
        <View testID="btn-resizing" role="button" onPress={() => layout.set(RESIZING)}>
          <Text>Resizing</Text>
        </View>
        <View testID="btn-one-pane" role="button" onPress={() => onePane.set(!onePane())}>
          <Text>One Pane</Text>
        </View>
        <View
          testID="btn-focus-p2"
          role="button"
          onPress={() => layout.update((now) => ({ ...now, focusedPaneId: "p2" }))}
        >
          <Text>Focus p2</Text>
        </View>
        <View testID="btn-divider-release" role="button" onPress={() => layout.set(RESIZED_SPLIT)}>
          <Text>Divider Release</Text>
        </View>
      </View>
      <SplitTree layout={layout} stageHidden={stageHidden} onePane={onePane} />
    </View>
  );
}

mount(() => <SplitTreeFixture />);
