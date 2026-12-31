import { type Accessor, Text, View } from "nsh";

import { CapsuleButton, glassClass, glassStyle, IconButton } from "../ui/index.ts";

/** What can be done with the selected agents, over the end of their list (decision 0184). */
export function SidebarSelectionBar(props: {
  readonly count: Accessor<number>;
  readonly onDelete: () => void;
  readonly onClear: () => void;
}) {
  return (
    <View
      testID="sidebar-selection"
      role="toolbar"
      accessibilityLabel="Selected agents"
      class={`absolute left-2 right-2 bottom-2 h-[40px] pl-3.5 pr-1.5 flex-row items-center gap-0.5 rounded-(--radius-capsule) ${glassClass("bg-surface-popover border border-line-overlay shadow-lg")}`}
      style={glassStyle()}
    >
      <Text
        accessibilityLiveRegion="polite"
        class="flex-1 min-w-0 text-(--text-body) font-semibold text-fg-on-popover tabular-nums select-none truncate"
      >
        {() => `${props.count()} selected`}
      </Text>
      <CapsuleButton
        testID="sidebar-selection-delete"
        tone="quietDanger"
        label="Delete…"
        keys="⌘⌫"
        onPress={props.onDelete}
      />
      <IconButton
        testID="sidebar-selection-clear"
        icon="x"
        size="md"
        iconSize="sm"
        tone="subtle"
        class="rounded-(--radius-capsule)"
        accessibilityLabel="Clear selection"
        onPress={props.onClear}
      />
    </View>
  );
}
