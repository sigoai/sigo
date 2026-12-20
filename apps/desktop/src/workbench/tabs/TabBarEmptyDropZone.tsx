import { type Accessor, signal, Text, View } from "nsh";

import {
  activeTabDropHighlight,
  beginPaneDragSession,
  clearPaneDragSession,
  isPaneDragPayload,
  type PaneDragPayload,
} from "../drag/index.ts";

export interface TabBarEmptyDropZoneProps {
  readonly spaceId: Accessor<string>;
  readonly onDetachPane: (payload: PaneDragPayload) => void;
}

/**
 * Trailing blank drop region inside `TabBar` that detaches a dragged pane into a new tab
 * (`SIGO-1110`).
 */
export function TabBarEmptyDropZone(props: TabBarEmptyDropZoneProps) {
  const emptyDropHovered = signal(false);

  return (
    <View
      testID="workbench-tabbar-drop-empty"
      role="region"
      accessibilityLabel="Drop pane here to open in a new tab"
      class={
        emptyDropHovered()
          ? "flex-1 h-[28px] min-w-[24px] mx-1 px-2 flex-row items-center justify-center rounded-(--radius-capsule) bg-accent-dim border border-accent"
          : "flex-1 h-[32px] min-w-[12px]"
      }
      canDrop={(value) =>
        isPaneDragPayload(value) && (value.spaceId === "" || value.spaceId === props.spaceId())
      }
      onDragEnter={(event) => {
        if (!isPaneDragPayload(event.value)) return;
        beginPaneDragSession(event.value);
        emptyDropHovered.set(true);
        activeTabDropHighlight.set({ kind: "newTab" });
      }}
      onDragOver={(event) => {
        if (!isPaneDragPayload(event.value)) return;
        emptyDropHovered.set(true);
        activeTabDropHighlight.set({ kind: "newTab" });
      }}
      onDragLeave={() => {
        emptyDropHovered.set(false);
        if (activeTabDropHighlight()?.kind === "newTab") {
          activeTabDropHighlight.set(null);
        }
      }}
      onDrop={(event) => {
        emptyDropHovered.set(false);
        if (!isPaneDragPayload(event.value)) return;
        const payload = event.value;
        clearPaneDragSession();
        props.onDetachPane(payload);
      }}
    >
      {() =>
        emptyDropHovered() ? (
          <Text class="text-(--text-caption) font-medium text-accent select-none">New tab</Text>
        ) : null
      }
    </View>
  );
}
