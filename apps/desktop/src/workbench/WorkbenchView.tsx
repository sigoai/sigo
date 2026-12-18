import { type Accessor, computed, Text, View } from "nsh";
import type { ShellSnapshot } from "sigo-native";

import { TerminalPaneView } from "./TerminalPaneView.tsx";

export interface WorkbenchViewProps {
  readonly snapshot: Accessor<ShellSnapshot>;
}

/**
 * Local workbench pane container for the tracer bullet (SIGO-1049).
 * Keys pane mounts on the set of pane IDs only so per-pane metadata revisions never tear down
 * live `CAMetalLayer` views. Full tabs, sidebar, split tree, and Peek land in SIGO-1053.
 */
export function WorkbenchView(props: WorkbenchViewProps) {
  const paneIdsKey = computed(() =>
    props
      .snapshot()
      .panes.map((pane) => pane.paneId)
      .join("\0"),
  );

  return (
    <View testID="desktop-workbench-root" class="flex-1 gap-2 p-2">
      <View
        testID="desktop-workbench-header"
        class="flex-row items-center justify-between px-2 py-1"
      >
        <Text testID="desktop-workbench-title" class="font-semibold">
          {() => props.snapshot().windowTitle}
        </Text>
        <Text testID="desktop-workbench-connection">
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
}
