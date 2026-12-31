import { type Accessor, computed, type JSX, type Point, Text, View } from "nsh";
import type { SidebarBotsSliceVm } from "sigo-native";

import { Icon } from "../ui/index.ts";
import type { SidebarActions } from "./sidebar-actions.ts";
import { rowKeyAction } from "./sidebar-row.ts";
import { SIDEBAR_HEAD, SIDEBAR_HEAD_NAME, SidebarHeadButton } from "./SidebarHeadButton.tsx";
import { SidebarUnavailable } from "./SidebarUnavailable.tsx";

export interface SidebarBotsGroupProps {
  readonly bots: Accessor<SidebarBotsSliceVm>;
  readonly empty: Accessor<boolean>;
  readonly rows: JSX.Element;
  readonly actions: Pick<SidebarActions, "openSettings" | "retryBots">;
  readonly onAdd: () => void;
  readonly onMenu: (at: Point) => void;
}

/** The place of the first Bot: an empty ring where its face will be (decision 0254). */
function NewBotRow(props: { readonly label: string; readonly onPress: () => void }) {
  return (
    <View
      testID="sidebar-group-add-bots"
      role="button"
      accessible={true}
      focusable={true}
      accessibilityLabel={props.label}
      class="h-[30px] shrink-0 pl-[9px] pr-2.5 flex-row items-center gap-[9px] rounded-(--radius-row) corner-squircle cursor-default select-none hover:bg-fill-hover focus-visible:outline-2 focus-visible:outline-line-focus"
      onPress={props.onPress}
      onKeyDown={(event) => {
        if (rowKeyAction(event.key) === "open") props.onPress();
      }}
    >
      <View class="w-[18px] h-[18px] -mx-px shrink-0 items-center justify-center rounded-(--radius-capsule) border border-dashed border-line-control">
        <Icon name="plus" size="xs" tone="subtle" />
      </View>
      <Text class="flex-1 min-w-0 text-(--text-body) text-fg-muted select-none truncate">
        New Bot
      </Text>
    </View>
  );
}

/** `Bots`, which is always there: its rows, or the place of the first, or why it is unavailable. */
export function SidebarBotsGroup(props: SidebarBotsGroupProps) {
  // Signed out there are no Bots to miss: the group leads to signing in.
  const problem = computed(() => (props.bots().signedIn ? props.bots().problem : null));
  const vacant = computed(() => props.empty() && !problem());
  const signedIn = computed(() => props.bots().signedIn);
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
        {() =>
          vacant() ? null : (
            <SidebarHeadButton
              testID="sidebar-group-add-bots"
              icon="plus"
              label={signedIn() ? "New Bot" : "Sign in to create Bots"}
              onPress={props.onAdd}
            />
          )
        }
      </View>
      <SidebarUnavailable
        testID="sidebar-bots-unavailable"
        feature="Bots"
        problem={problem}
        onRetry={props.actions.retryBots}
        onOpenSettings={() => props.actions.openSettings("general")}
      />
      {() =>
        vacant() ? (
          <NewBotRow
            label={signedIn() ? "New Bot" : "New Bot, sign in first"}
            onPress={props.onAdd}
          />
        ) : null
      }
      {props.rows}
    </View>
  );
}
