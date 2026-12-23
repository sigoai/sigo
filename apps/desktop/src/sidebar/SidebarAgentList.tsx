import { type Accessor, computed, type JSX, type Point, Text, View } from "nsh";

import { foldTailLabel, Scroll } from "../ui/index.ts";
import type { SidebarAgentGroup, SidebarSort } from "./sidebar-agent-groups.ts";
import type { SidebarAgent } from "./sidebar-agents.ts";
import type { SidebarRow } from "./sidebar-row.ts";
import { SidebarAgentGroupHead, stateWordClass } from "./SidebarAgentGroupHead.tsx";
import { SIDEBAR_HEAD, SIDEBAR_HEAD_NAME, SidebarHeadButton } from "./SidebarHeadButton.tsx";

export interface SidebarAgentListProps {
  readonly agents: Accessor<readonly SidebarAgent[]>;
  readonly groups: Accessor<readonly SidebarAgentGroup[]>;
  readonly sort: Accessor<SidebarSort>;
  readonly onSort: (sort: SidebarSort) => void;
  readonly onFold: (key: string, open: boolean) => void;
  readonly onGroupMenu: (group: SidebarAgentGroup, at: Point) => void;
  readonly rows: (list: Accessor<readonly SidebarRow[]>) => JSX.Element;
}

/** `Agents`: every agent once, in groups that fold, by what needs you or by Space (rule M3). */
export function SidebarAgentList(props: SidebarAgentListProps) {
  const byNeed = computed(() => props.sort() === "need");
  const needing = computed(() => props.agents().filter((agent) => agent.state === "needs").length);
  return (
    <Scroll
      testID="sidebar-agents"
      class="flex-1 min-h-[40%]"
      contentClass="px-2.5 pb-3 flex-col"
      fadingEdgeLength={24}
    >
      <View role="region" accessibilityLabel="Agents" class="shrink-0 flex-col">
        <View class={SIDEBAR_HEAD}>
          <View class="flex-1 min-w-0 flex-row items-center gap-1.5">
            <Text class={`shrink-0 ${SIDEBAR_HEAD_NAME}`}>Agents</Text>
            <Text
              testID="sidebar-agents-count"
              class="shrink-0 text-(--text-label) text-fg-subtle tabular-nums select-none"
            >
              {() => String(props.agents().length)}
            </Text>
            {() =>
              !byNeed() && needing() > 0 ? (
                <Text
                  testID="sidebar-agents-need"
                  class={`shrink min-w-0 text-(--text-label) font-medium ${stateWordClass("needs")} select-none truncate`}
                >
                  {() => foldTailLabel(needing(), 0)}
                </Text>
              ) : null
            }
          </View>
          <SidebarHeadButton
            testID="sidebar-agents-sort"
            icon="sort"
            label={byNeed() ? "Sorted by what needs you" : "Sorted by Space"}
            onPress={() => props.onSort(byNeed() ? "space" : "need")}
          />
        </View>
        <View class="flex-col gap-1">
          <Each of={props.groups()} key={(group) => group.key}>
            {(group) => (
              <View
                testID={`sidebar-${group().key}`}
                role="region"
                accessibilityLabel={group().label}
                class="shrink-0 flex-col gap-px"
              >
                <SidebarAgentGroupHead
                  group={group}
                  onFold={props.onFold}
                  onMenu={props.onGroupMenu}
                />
                {props.rows(() => group().rows)}
              </View>
            )}
          </Each>
        </View>
      </View>
    </Scroll>
  );
}
