import { type Accessor, Text, View } from "nsh";
import type {
  ComputerGroupSliceVm,
  InboxEntrySliceVm,
  SidebarBotsSliceVm,
  SidebarInboxSliceVm,
  SidebarSpacesSliceVm,
} from "sigo-native";

import { computerIcon } from "../sidebar/sidebar-row.ts";
import { resolveComputerStatusInfo } from "../sidebar/spaces-model.ts";
import { AgentMark, BotMark, Icon, StatusIndicator } from "../ui/index.ts";
import { botToneOf } from "./home-stack.ts";
import { runningOn } from "./home-targets.ts";

export interface HomeTraysProps {
  readonly spaces: Accessor<SidebarSpacesSliceVm | undefined>;
  readonly inbox: Accessor<SidebarInboxSliceVm | undefined>;
  readonly bots: Accessor<SidebarBotsSliceVm | undefined>;
  readonly targetSpaceId: Accessor<string>;
  readonly onTarget: (spaceId: string) => void;
  readonly onOpen: (entry: InboxEntrySliceVm) => void;
  readonly nowMs: Accessor<number>;
}

/** More than this is the work of the sidebar, which lists every agent. */
const SHOWN_RUNS = 3;

/** Your computers: what runs now with its latest line, and the Spaces to aim at (`DeskHome`). */
export function HomeTrays(props: HomeTraysProps) {
  const computers = () => props.spaces()?.computers ?? [];

  const run = (entry: Accessor<InboxEntrySliceVm>) => {
    const tone = () => botToneOf(entry(), props.bots());
    return (
      <View
        testID={`home-run-${entry().terminalId}`}
        role="button"
        accessibilityLabel={`Open ${entry().title}`}
        class="flex-col gap-[3px] px-3 py-2.5 rounded-(--radius-card) corner-squircle bg-surface-popover border-[0.5px] border-line hover:opacity-90 cursor-default focus-visible:outline-2 focus-visible:outline-line-focus"
        onPress={() => props.onOpen(entry())}
      >
        <View class="flex-row items-center gap-[9px]">
          {() =>
            tone() === null ? (
              <AgentMark agent={entry().agent} fallback="agent" />
            ) : (
              <BotMark tone={tone()} />
            )
          }
          <Text class="flex-1 text-(--text-body) leading-[18px] font-medium text-fg truncate select-none">
            {entry().title}
          </Text>
          <StatusIndicator state="In progress" quiet />
        </View>
        {() =>
          entry().message ? (
            <Text class="pl-[25px] font-mono text-(--text-label) leading-[16px] text-fg-subtle truncate select-none">
              {entry().message}
            </Text>
          ) : null
        }
      </View>
    );
  };

  const tray = (computer: Accessor<ComputerGroupSliceVm>) => {
    const status = () => resolveComputerStatusInfo(computer(), { nowMs: props.nowMs() });
    const off = () => status().offlineVisual;
    const runs = () => (off() ? [] : runningOn(props.inbox(), computer().environmentId));
    const empty = () => {
      if (off()) return "It will show up here when it is back.";
      const more = runs().length - SHOWN_RUNS;
      if (more > 0) return `${more} more at work`;
      return runs().length === 0 ? "Nothing running" : "";
    };
    return (
      <View
        testID={`home-computer-${computer().environmentId}`}
        role="region"
        accessibilityLabel={computer().name}
        class="flex-1 min-w-[240px] min-h-[148px] flex-col gap-2.5 px-3 pt-3.5 pb-2.5 rounded-(--radius-panel) corner-squircle bg-surface-pane-dim"
      >
        <View class="px-1 flex-row items-center gap-[9px]">
          <Icon name={computerIcon(computer())} size="md" tone={off() ? "subtle" : "default"} />
          <Text
            class={`flex-1 text-(--text-body) leading-[20px] font-medium truncate select-none ${off() ? "text-fg-subtle" : "text-fg"}`}
          >
            {computer().name}
          </Text>
          <Text class="text-(--text-label) text-fg-subtle select-none">{status().label ?? ""}</Text>
        </View>
        <Each
          of={runs().slice(0, SHOWN_RUNS)}
          key={(entry) => `${entry.coreId}:${entry.terminalId}`}
        >
          {run}
        </Each>
        {() =>
          empty() ? (
            <Text class="px-1.5 py-1 text-(--text-body) leading-[18px] text-fg-subtle select-none">
              {empty()}
            </Text>
          ) : null
        }
        <View class="mt-auto flex-row flex-wrap gap-0.5">
          <Each
            of={computer().spaces.filter((space) => !space.nested)}
            key={(space) => space.spaceId}
          >
            {(space) => {
              const aimed = () => props.targetSpaceId() === space().spaceId;
              return (
                <View
                  testID={`home-space-${space().spaceId}`}
                  role="button"
                  accessibilityLabel={`Work in ${space().displayName}`}
                  accessibilityState={{ pressed: aimed(), disabled: off() }}
                  class={`h-[26px] max-w-full px-[9px] items-center justify-center rounded-(--radius-row) corner-squircle cursor-default focus-visible:outline-2 focus-visible:outline-line-focus ${aimed() ? "bg-fill-regular" : off() ? "" : "hover:bg-fill-hover"}`}
                  onPress={() => {
                    if (!off()) props.onTarget(space().spaceId);
                  }}
                >
                  <Text
                    class={`text-(--text-label) truncate select-none ${off() ? "text-fg-disabled" : aimed() ? "text-fg" : "text-fg-muted"}`}
                  >
                    {space().displayName}
                  </Text>
                </View>
              );
            }}
          </Each>
        </View>
      </View>
    );
  };

  return (
    <View
      testID="home-computers"
      role="region"
      accessibilityLabel="Your computers"
      class={`w-full shrink-0 mt-9 flex-row flex-wrap gap-3 ${computers().length > 1 ? "max-w-[1040px]" : "max-w-[680px]"}`}
    >
      <Each of={computers()} key={(computer) => computer.environmentId}>
        {tray}
      </Each>
    </View>
  );
}
