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
}

/**
 * Full native workbench shell (`DeskShell.dc.html`, `PaneCard.dc.html`, `TerminalPeek.dc.html`,
 * `MainUndoClose.dc.html`, `SIGO-1053`).
 *
 * When a layout document is projected by `sigo-layout-client`, renders the native Sidebar,
 * TabBar, recursive SplitTree with `sigo.divider` handles, PaneChrome, TerminalPeek overlay, and
 * UndoCloseToast. Falls back to the flat pane strip when terminals are mounted directly without a
 * seeded layout document (`SIGO-1049` compatibility).
 */
export function WorkbenchView(props: WorkbenchViewProps) {
  const hasLayoutTree = computed(() => {
    const currentLayout = props.layout?.();
    return Boolean(currentLayout && currentLayout.connected && currentLayout.spaces.length > 0);
  });

  const tokens = computed(() =>
    workbenchTokens(props.webSurface?.().resolvedTheme ?? props.layout?.().theme ?? "dark"),
  );
  const compactDensity = computed(() => props.webSurface?.().density === "compact");

  const paneIdsKey = computed(() =>
    props
      .snapshot()
      .panes.filter((pane) => pane.paneId !== "__sigo_scratch__")
      .map((pane) => pane.paneId)
      .join("\0"),
  );

  return (
    <View testID="desktop-workbench-root" class="flex-1">
      {() => {
        const layoutAccessor = props.layout;
        if (layoutAccessor && hasLayoutTree()) {
          return (
            <View
              testID="desktop-workbench-layout"
              class="flex-1 flex-row"
              style={{ backgroundColor: tokens().surfaceGround }}
            >
              <Sidebar layout={layoutAccessor} />
              <View
                class={compactDensity() ? "relative flex-1 gap-1 p-1" : "relative flex-1 gap-2 p-2"}
              >
                <TabBar layout={layoutAccessor} />
                <WorktreePickerOverlay layout={layoutAccessor} />
                <SplitTree layout={layoutAccessor} snapshot={props.snapshot} />
                {props.scratch ? (
                  <ScratchSheet
                    scratch={props.scratch}
                    snapshot={props.snapshot}
                    theme={props.webSurface?.().resolvedTheme ?? layoutAccessor().theme}
                  />
                ) : null}
                <TerminalPeekOverlay layout={layoutAccessor} />
                <UndoCloseToast layout={layoutAccessor} />
              </View>
            </View>
          );
        }

        return (
          <View class="flex-1 gap-2 p-2" style={{ backgroundColor: tokens().surfaceGround }}>
            <View
              testID="desktop-workbench-header"
              class="flex-row items-center justify-between px-2 py-1"
            >
              <Text
                testID="desktop-workbench-title"
                class="font-semibold"
                style={{ color: tokens().fg }}
              >
                {() => props.snapshot().windowTitle}
              </Text>
              <Text testID="desktop-workbench-connection" style={{ color: tokens().fgMuted }}>
                {() => `This computer | ${props.snapshot().connectionState}`}
              </Text>
            </View>
            <View testID="desktop-workbench-panes" class="flex-1 flex-row gap-2">
              {() => {
                const key = paneIdsKey();
                const ids = key.length > 0 ? key.split("\0") : [];
                return ids.map((paneId) => (
                  <TerminalPaneView paneId={paneId} snapshot={props.snapshot} />
                ));
              }}
            </View>
          </View>
        );
      }}
    </View>
  );
}
