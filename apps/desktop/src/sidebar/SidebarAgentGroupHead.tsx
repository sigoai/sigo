import { type Accessor, type Point, Text, View } from "nsh";

import { FoldTail, foldTailLabel, Icon } from "../ui/index.ts";
import type { SidebarAgentGroup } from "./sidebar-agent-groups.ts";
import type { SidebarRowState } from "./sidebar-row.ts";

/* oxlint-disable sigo/shell-visual-literal, sigo/blue-in-progress-only -- status tokens mixed with a little of the text color, so the small letters are readable on the light ground (4.5:1, decision 0179); the group is the state itself */
const STATE_WORD_CLASS: Partial<Record<SidebarRowState, string>> = {
  needs: "text-[color-mix(in_oklch,var(--status-attention)_88%,var(--fg))]",
  done: "text-[color-mix(in_oklch,var(--status-done)_88%,var(--fg))]",
  working: "text-[color-mix(in_oklch,var(--status-active)_88%,var(--fg))]",
};
/* oxlint-enable sigo/shell-visual-literal, sigo/blue-in-progress-only -- end of the state words */

/** The color of a state written as a word. */
export function stateWordClass(state: SidebarRowState | null): string {
  return (state && STATE_WORD_CLASS[state]) || "text-fg-muted";
}

/** The name of a group of agents. All of it folds the group and opens it again. */
export function SidebarAgentGroupHead(props: {
  readonly group: Accessor<SidebarAgentGroup>;
  readonly onFold: (key: string, open: boolean) => void;
  readonly onMenu: (group: SidebarAgentGroup, at: Point) => void;
}) {
  const group = props.group;
  const toggle = () => props.onFold(group().key, !group().open);
  const label = () => {
    const { tail, count } = group();
    return [group().label, String(count), tail ? foldTailLabel(tail.needs, tail.working) : ""]
      .filter(Boolean)
      .join(", ");
  };
  return (
    <View
      testID={`sidebar-fold-${group().key}`}
      role="button"
      accessible={true}
      focusable={true}
      accessibilityLabel={label()}
      accessibilityState={{ expanded: group().open }}
      class="h-[26px] shrink-0 pl-[9px] pr-2.5 flex-row items-center gap-1.5 rounded-(--radius-row) cursor-default select-none"
      onPress={toggle}
      onContextMenu={(event) => props.onMenu(group(), event.pagePosition)}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") toggle();
        else if (event.key === "ArrowRight") props.onFold(group().key, true);
        else if (event.key === "ArrowLeft") props.onFold(group().key, false);
      }}
    >
      <Text
        class={`shrink min-w-0 text-(--text-label) font-medium ${stateWordClass(group().state)} select-none truncate`}
      >
        {() => group().label}
      </Text>
      <Text class="flex-1 text-(--text-label) text-fg-subtle tabular-nums select-none">
        {() => String(group().count)}
      </Text>
      {() =>
        group().tail ? (
          <FoldTail
            testID={`sidebar-tail-${group().key}`}
            needs={group().tail?.needs ?? 0}
            working={group().tail?.working ?? 0}
          />
        ) : null
      }
      <Icon name={group().open ? "chevron-down" : "chevron-right"} size="xs" tone="subtle" />
    </View>
  );
}
