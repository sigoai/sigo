import { type Accessor, computed, Text, View } from "nsh";
import type { AccountSnapshot, SidebarBotsSliceVm, UpdaterSnapshot } from "sigo-native";

import { AttentionDot, Icon, IconButton, Tooltip } from "../ui/index.ts";
import { FootUpdateButton } from "../updater/FootUpdateButton.tsx";
import type { SidebarActions } from "./sidebar-actions.ts";

export interface SidebarFooterProps {
  readonly account: Accessor<AccountSnapshot | undefined>;
  readonly bots: Accessor<SidebarBotsSliceVm | undefined>;
  /** Route of the page over the work area, or empty. */
  readonly route: Accessor<string>;
  /** This computer needs attention (decision 0152). */
  readonly computerNotice: Accessor<boolean>;
  /** A device waits for approval on this computer. */
  readonly deviceWaiting: Accessor<boolean>;
  readonly updater: Accessor<UpdaterSnapshot | undefined>;
  readonly actions: Pick<SidebarActions, "openSettings" | "runUpdate">;
  readonly onOpenTasks: () => void;
}

/**
 * The foot of the sidebar (`DeskShell.dc.html`, decision 0239): Tasks at the left, Settings at the
 * right. Signed out, `Sign in` stands in the place of Tasks. The next version of Sigo waits
 * between them (decision 0256).
 */
export function SidebarFooter(props: SidebarFooterProps) {
  const signedIn = computed(
    () => props.account()?.phase === "signedIn" || Boolean(props.bots()?.signedIn),
  );
  const deviceNotice = computed(
    () => props.deviceWaiting() || Boolean(props.bots()?.footerAttentionDot),
  );
  const notice = computed(() => props.computerNotice() || deviceNotice());
  const noticeSays = () =>
    props.deviceWaiting()
      ? "A device waits for approval"
      : props.computerNotice()
        ? "This computer needs attention"
        : "Account and devices needs attention";
  const mentionWaits = computed(() => Boolean(props.bots()?.mentionWaiting));
  // The list is read at sign-in. A mention proves a Workspace that was joined since.
  const tasks = computed(() => mentionWaits() || (props.bots()?.workspaces.length ?? 0) > 0);
  const tasksInFront = computed(() => props.route().startsWith("/?workspaces"));

  const openSettings = () =>
    props.actions.openSettings(
      // Someone waits at the other device, so that comes first.
      deviceNotice() ? "devices" : props.computerNotice() ? "general" : undefined,
    );
  const signIn = () => props.actions.openSettings("account");

  return (
    <View testID="sidebar-footer" class="mt-2 h-[30px] shrink-0 flex-row items-center gap-0.5">
      {() =>
        signedIn() ? null : (
          <View
            testID="sidebar-sign-in"
            role="button"
            accessible={true}
            focusable={true}
            accessibilityLabel="Sign in"
            class="flex-1 h-[30px] pl-[9px] pr-2.5 flex-row items-center gap-2 rounded-(--radius-row) corner-squircle hover:bg-fill-hover cursor-default select-none"
            onPress={signIn}
            onKeyDown={(event) => {
              if (event.key === "Enter" || event.key === " ") signIn();
            }}
          >
            <Icon name="user-circle" size="md" tone="muted" />
            <Text class="flex-1 text-(--text-body) text-fg select-none truncate">Sign in</Text>
          </View>
        )
      }
      {() =>
        signedIn() && tasks() ? (
          <View class="relative shrink-0 ml-[3px]">
            <IconButton
              testID="sidebar-tasks"
              icon="square-kanban"
              iconSize="md"
              tone={tasksInFront() ? "default" : "subtle"}
              selected={tasksInFront()}
              class={tasksInFront() ? "bg-fill-selected" : ""}
              accessibilityLabel={mentionWaits() ? "Tasks, someone waits for you" : "Tasks"}
              tooltip={<Tooltip>Tasks</Tooltip>}
              onPress={props.onOpenTasks}
            />
            {() =>
              mentionWaits() ? (
                <AttentionDot
                  testID="sidebar-tasks-dot"
                  class="absolute top-0.5 right-0.5"
                  accessibilityLabel="Someone waits for you"
                />
              ) : null
            }
          </View>
        ) : null
      }
      {() => (signedIn() ? <View class="flex-1" /> : null)}
      <FootUpdateButton
        updater={props.updater}
        onRun={props.actions.runUpdate}
        onShowProgress={() => props.actions.openSettings("general")}
      />
      <View class="relative shrink-0 mr-[3px]">
        <IconButton
          testID="sidebar-settings"
          icon="settings"
          iconSize="md"
          tone="subtle"
          accessibilityLabel="Settings"
          tooltip={<Tooltip>Settings ⌘,</Tooltip>}
          onPress={openSettings}
        />
        {() =>
          notice() ? (
            <AttentionDot
              testID="sidebar-settings-notice"
              class="absolute top-0.5 right-0.5"
              accessibilityLabel={noticeSays()}
            />
          ) : null
        }
      </View>
    </View>
  );
}
