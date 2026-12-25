import { type Accessor, computed, type Point, Text, View } from "nsh";

import { FoldTail, foldTailLabel, Icon } from "../ui/index.ts";
import type { SidebarAgentGroup } from "./sidebar-agent-groups.ts";

/**
 * The name of a group of agents. All of it folds the group and opens it again. The heads look
 * alike, whatever the state, and an empty one has nothing to fold (decision 0195).
 */
export function SidebarAgentGroupHead(props: {
  readonly group: Accessor<SidebarAgentGroup>;
  readonly onFold: (key: string, open: boolean) => void;
  readonly onMenu: (group: SidebarAgentGroup, at: Point) => void;
}) {
  const group = props.group;
  const empty = computed(() => group().count === 0);
  const fold = (open: boolean) => {
    if (!empty()) props.onFold(group().key, open);
  };
  const toggle = () => fold(!group().open);
  const label = () => {
    const { tail, count } = group();
    return [group().label, String(count), tail ? foldTailLabel(tail.needs, tail.working) : ""]
      .filter(Boolean)
      .join(", ");
  };
  return (
    <View
      testID={`sidebar-fold-${group().key}`}
      role={empty() ? "text" : "button"}
      accessible={true}
      focusable={!empty()}
      accessibilityLabel={label()}
      accessibilityState={empty() ? {} : { expanded: group().open }}
      class="h-[26px] shrink-0 pl-[9px] pr-2.5 flex-row items-center gap-1.5 rounded-(--radius-row) cursor-default select-none"
      onPress={toggle}
      onContextMenu={(event) => props.onMenu(group(), event.pagePosition)}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") toggle();
        else if (event.key === "ArrowRight") fold(true);
        else if (event.key === "ArrowLeft") fold(false);
      }}
    >
      <Text class="shrink min-w-0 text-(--text-label) text-fg-subtle select-none truncate">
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
      {() =>
        empty() ? null : (
          <Icon name={group().open ? "chevron-down" : "chevron-right"} size="xs" tone="subtle" />
        )
      }
    </View>
  );
}
