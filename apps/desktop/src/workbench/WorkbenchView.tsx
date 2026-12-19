import { type Accessor, computed, Text, View } from "nsh";
import type {
  LayoutShellSnapshot,
  ScratchSnapshot,
  ShellSnapshot,
  WebSurfaceSnapshot,
} from "sigo-native";

import { UndoCloseToast } from "./chrome/UndoCloseToast.tsx";
import { TerminalPeekOverlay } from "./peek/TerminalPeekOverlay.tsx";
import { ScratchSheet } from "./scratch/ScratchSheet.tsx";
import { SplitTree } from "./split/SplitTree.tsx";
import { Sidebar } from "./tabs/Sidebar.tsx";
import { TabBar } from "./tabs/TabBar.tsx";
import { TerminalPaneView } from "./TerminalPaneView.tsx";
import { workbenchTokens } from "./tokens.ts";
import { WorktreePickerOverlay } from "./worktree/WorktreePickerOverlay.tsx";

export interface WorkbenchViewProps {
  readonly snapshot: Accessor<ShellSnapshot>;
  readonly layout?: Accessor<LayoutShellSnapshot>;
  readonly scratch?: Accessor<ScratchSnapshot>;
  readonly webSurface?: Accessor<WebSurfaceSnapshot>;
  readonly stageHidden?: Accessor<boolean>;
}

function WorkbenchLayoutShell(props: {
  readonly layout: Accessor<LayoutShellSnapshot>;
  readonly snapshot: Accessor<ShellSnapshot>;
  readonly scratch?: Accessor<ScratchSnapshot>;
  readonly webSurface?: Accessor<WebSurfaceSnapshot>;
  readonly stageHidden?: Accessor<boolean>;
}) {
  const tokens = computed(() =>
    workbenchTokens(props.webSurface?.().resolvedTheme ?? props.layout().theme ?? "dark"),
  );
  const compactDensity = computed(() => props.webSurface?.().density === "compact");
  const resolvedTheme = computed(() => props.webSurface?.().resolvedTheme ?? props.layout().theme);

  return (
    <View
      testID="desktop-workbench-layout"
      class="flex-1 flex-row"
      style={{ backgroundColor: tokens().surfaceGround }}
    >
      <Sidebar layout={props.layout} />
      <View class={compactDensity() ? "relative flex-1 gap-1 p-1" : "relative flex-1 gap-2 p-2"}>
        <TabBar layout={props.layout} />
        <WorktreePickerOverlay layout={props.layout} />
        <SplitTree
          layout={props.layout}
          snapshot={props.snapshot}
          {...(props.stageHidden ? { stageHidden: props.stageHidden } : {})}
        />
        {props.scratch ? (
          <ScratchSheet scratch={props.scratch} snapshot={props.snapshot} theme={resolvedTheme()} />
        ) : null}
        <TerminalPeekOverlay layout={props.layout} />
        <UndoCloseToast layout={props.layout} />
      </View>
    </View>
  );
}

function WorkbenchFallbackStrip(props: {
  readonly snapshot: Accessor<ShellSnapshot>;
  readonly layout?: Accessor<LayoutShellSnapshot>;
  readonly webSurface?: Accessor<WebSurfaceSnapshot>;
}) {
  const tokens = computed(() =>
    workbenchTokens(props.webSurface?.().resolvedTheme ?? props.layout?.().theme ?? "dark"),
  );
  const paneIds = computed(() =>
    props
      .snapshot()
      .panes.filter((pane) => pane.paneId !== "__sigo_scratch__")
      .map((pane) => pane.paneId),
  );

  return (
    <View class="flex-1 gap-2 p-2" style={{ backgroundColor: tokens().surfaceGround }}>
      <View
        testID="desktop-workbench-header"
        class="flex-row items-center justify-between px-2 py-1"
      >
        <Text testID="desktop-workbench-title" class="font-semibold" style={{ color: tokens().fg }}>
          {() => props.snapshot().windowTitle}
        </Text>
        <Text testID="desktop-workbench-connection" style={{ color: tokens().fgMuted }}>
          {() => `This computer | ${props.snapshot().connectionState}`}
        </Text>
      </View>
      <View testID="desktop-workbench-panes" class="flex-1 flex-row gap-2">
        <Each of={paneIds()} key={(paneId) => paneId}>
          {(paneId) => <TerminalPaneView paneId={paneId()} snapshot={props.snapshot} />}
        </Each>
      </View>
    </View>
  );
}

/**
 * Full native workbench shell (`DeskShell.dc.html`, `PaneCard.dc.html`, `TerminalPeek.dc.html`,
 * `MainUndoClose.dc.html`, `SIGO-1053`, `SIGO-1117`).
 *
 * Isolates the `hasLayoutTree` branch switch so `layout`, `tokens`, and `webSurface` updates never
 * unmount or rebuild `WorkbenchLayoutShell` or its flat `SplitTree` pane stage.
 */
export function WorkbenchView(props: WorkbenchViewProps) {
  const hasLayoutTree = computed(() => {
    const currentLayout = props.layout?.();
    return Boolean(currentLayout && currentLayout.connected && currentLayout.spaces.length > 0);
  });

  return (
    <View testID="desktop-workbench-root" class="flex-1">
      {() => {
        const layoutAccessor = props.layout;
        if (layoutAccessor && hasLayoutTree()) {
          return (
            <WorkbenchLayoutShell
              layout={layoutAccessor}
              snapshot={props.snapshot}
              {...(props.scratch ? { scratch: props.scratch } : {})}
              {...(props.webSurface ? { webSurface: props.webSurface } : {})}
              {...(props.stageHidden ? { stageHidden: props.stageHidden } : {})}
            />
          );
        }
        return (
          <WorkbenchFallbackStrip
            snapshot={props.snapshot}
            {...(props.layout ? { layout: props.layout } : {})}
            {...(props.webSurface ? { webSurface: props.webSurface } : {})}
          />
        );
      }}
    </View>
  );
}
