import {
  type Accessor,
  computed,
  effect,
  type JSX,
  keymap,
  type Point,
  signal,
  Text,
  View,
} from "nsh";

import { foldTailLabel, Scroll } from "../ui/index.ts";
import {
  groupRows,
  isGroupOpen,
  type SidebarAgentGroup,
  type SidebarSort,
  WITHOUT_TAB_GROUP,
} from "./sidebar-agent-groups.ts";
import type { SidebarAgent } from "./sidebar-agents.ts";
import type { SidebarFolds, SidebarRow } from "./sidebar-row.ts";
import type { AgentSelection } from "./sidebar-selection.ts";
import { SidebarAgentGroupHead } from "./SidebarAgentGroupHead.tsx";
import { SIDEBAR_HEAD, SIDEBAR_HEAD_NAME, SidebarHeadButton } from "./SidebarHeadButton.tsx";
import { SidebarSelectionBar } from "./SidebarSelectionBar.tsx";

export interface SidebarAgentListProps {
  readonly agents: Accessor<readonly SidebarAgent[]>;
  readonly groups: Accessor<readonly SidebarAgentGroup[]>;
  readonly folds: Accessor<SidebarFolds>;
  /** Row key of the agent in front, or empty. */
  readonly front: Accessor<string>;
  readonly sort: Accessor<SidebarSort>;
  readonly onGroupBy: () => void;
  readonly onFold: (key: string, open: boolean) => void;
  readonly onGroupMenu: (group: SidebarAgentGroup, at: Point) => void;
  readonly rows: (list: Accessor<readonly SidebarRow[]>) => JSX.Element;
  readonly selection: AgentSelection;
  readonly onDelete: (rows: readonly SidebarRow[]) => void;
}

function AgentGroup(
  props: Pick<SidebarAgentListProps, "folds" | "front" | "rows" | "onFold" | "onGroupMenu"> & {
    readonly group: Accessor<SidebarAgentGroup>;
  },
) {
  const group = props.group;
  const open = computed(() => isGroupOpen(group(), props.folds(), props.front()));
  return (
    <View
      testID={`sidebar-${group().key}`}
      role="region"
      accessibilityLabel={group().label}
      class="shrink-0 flex-col gap-px"
    >
      <SidebarAgentGroupHead
        group={group}
        open={open}
        onFold={props.onFold}
        onMenu={props.onGroupMenu}
      />
      {props.rows(() => (open() ? groupRows(group(), props.front()) : []))}
    </View>
  );
}

/** `Agents`: every agent once, in groups that fold, by state or by Space (rule M3). */
export function SidebarAgentList(props: SidebarAgentListProps) {
  const byNeed = computed(() => props.sort() === "need");
  const needing = computed(() => props.agents().filter((agent) => agent.state === "needs").length);
  const count = computed(() =>
    props
      .groups()
      .filter((group) => group.key !== WITHOUT_TAB_GROUP)
      .reduce((sum, group) => sum + group.count, 0),
  );
  const selected = computed(() => props.selection.rows().length);
  const selecting = computed(() => selected() > 0);
  const deleteSelected = () => props.onDelete(props.selection.rows());
  // Only while the list has the keyboard: in a terminal both keys are the program's.
  const focused = signal(false);
  effect(() => {
    if (!selecting() || !focused()) return;
    const options = { repeat: false, overFocused: true } as const;
    const unbind = [
      keymap.bind("escape", props.selection.clear, options),
      keymap.bind("mod+backspace", deleteSelected, options),
    ];
    return () => {
      for (const off of unbind) off();
    };
  });
  return (
    <View
      class="relative flex-1 min-h-[40%] flex-col"
      onFocusIn={() => focused.set(true)}
      onFocusOut={() => focused.set(false)}
    >
      <Scroll
        testID="sidebar-agents"
        class="flex-1"
        contentClass={`px-2.5 ${selecting() ? "pb-14" : "pb-3"} flex-col`}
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
                {() => String(count())}
              </Text>
              {() =>
                !byNeed() && needing() > 0 ? (
                  <Text
                    testID="sidebar-agents-need"
                    class="shrink min-w-0 text-(--text-label) font-medium text-fg-muted select-none truncate"
                  >
                    {() => foldTailLabel(needing(), 0)}
                  </Text>
                ) : null
              }
            </View>
            <SidebarHeadButton
              testID="sidebar-agents-group-by"
              icon={byNeed() ? "states" : "grip"}
              label={byNeed() ? "Group by: State" : "Group by: Space"}
              onPress={props.onGroupBy}
            />
          </View>
          <View class="flex-col gap-1">
            <Each of={props.groups()} key={(group) => group.key}>
              {(group) => (
                <AgentGroup
                  group={group}
                  folds={props.folds}
                  front={props.front}
                  rows={props.rows}
                  onFold={props.onFold}
                  onGroupMenu={props.onGroupMenu}
                />
              )}
            </Each>
          </View>
        </View>
      </Scroll>
      {() =>
        selecting() ? (
          <SidebarSelectionBar
            count={selected}
            onDelete={deleteSelected}
            onClear={props.selection.clear}
          />
        ) : null
      }
    </View>
  );
}
