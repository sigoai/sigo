import { type Accessor, computed, type JSX, type Point, Text, View } from "nsh";
import type { SidebarBotsSliceVm } from "sigo-native";

import type { SidebarActions } from "./sidebar-actions.ts";
import { SIDEBAR_HEAD, SIDEBAR_HEAD_NAME, SidebarHeadButton } from "./SidebarHeadButton.tsx";
import { SidebarSays } from "./SidebarSays.tsx";
import { SidebarUnavailable } from "./SidebarUnavailable.tsx";

export interface SidebarBotsGroupProps {
  readonly bots: Accessor<SidebarBotsSliceVm>;
  readonly empty: Accessor<boolean>;
  readonly rows: JSX.Element;
  readonly actions: Pick<SidebarActions, "openSettings" | "retryBots">;
  readonly onAdd: () => void;
  readonly onMenu: (at: Point) => void;
}

/** `Bots`, which is always there: its rows, or what it holds, or why it is unavailable. */
export function SidebarBotsGroup(props: SidebarBotsGroupProps) {
  // Signed out there are no Bots to miss: the group leads to signing in.
  const problem = computed(() => (props.bots().signedIn ? props.bots().problem : null));
  return (
    <View
      testID="sidebar-group-bots"
      role="region"
      accessibilityLabel="Bots"
      class="shrink-0 flex-col gap-px"
    >
      <View
        testID="sidebar-group-label-bots"
        class={SIDEBAR_HEAD}
        onContextMenu={(event) => props.onMenu(event.pagePosition)}
      >
        <Text class={`flex-1 ${SIDEBAR_HEAD_NAME}`}>Bots</Text>
        <SidebarHeadButton
          testID="sidebar-group-add-bots"
          icon="plus"
          label={props.bots().signedIn ? "New Bot" : "Sign in to create Bots"}
          onPress={props.onAdd}
        />
      </View>
      <SidebarUnavailable
        testID="sidebar-bots-unavailable"
        feature="Bots"
        problem={problem}
        onRetry={props.actions.retryBots}
        onOpenSettings={() => props.actions.openSettings("general")}
      />
      <SidebarSays when={() => props.empty() && !problem()} text="They work while you are away." />
      {props.rows}
    </View>
  );
}
