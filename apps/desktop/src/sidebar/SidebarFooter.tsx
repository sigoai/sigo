import { type Accessor, computed, Text, View } from "nsh";
import type { AccountSnapshot, SidebarBotsSliceVm, UpdaterSnapshot } from "sigo-native";

import { AttentionDot, Icon, IconButton, popupMenu, Tooltip } from "../ui/index.ts";
import { FootUpdateButton } from "../updater/FootUpdateButton.tsx";
import type { SidebarActions } from "./sidebar-actions.ts";
import { accountMenu } from "./sidebar-menus.ts";
import type { PageInFront } from "./sidebar-row.ts";

export interface SidebarFooterProps {
  readonly account: Accessor<AccountSnapshot | undefined>;
  readonly bots: Accessor<SidebarBotsSliceVm | undefined>;
  readonly page: Accessor<PageInFront>;
  /** This computer needs attention (decision 0152). */
  readonly computerNotice: Accessor<boolean>;
  /** A device waits for approval on this computer. */
  readonly deviceWaiting: Accessor<boolean>;
  readonly updater: Accessor<UpdaterSnapshot | undefined>;
  readonly actions: Pick<SidebarActions, "openSettings" | "runUpdate" | "signOut">;
  readonly onOpenTasks: () => void;
}

/**
 * The foot of the sidebar (`DeskShell.dc.html`, decision 0268): the person at the left, with a menu,
 * Tasks and Settings at the right. Signed out, `Sign in` stands in the place of the person. The next
 * version of Sigo waits between Tasks and Settings (decision 0260).
 */
export function SidebarFooter(props: SidebarFooterProps) {
  const signedIn = computed(
    () => props.account()?.phase === "signedIn" || Boolean(props.bots()?.signedIn),
  );
  const name = computed(() => {
    const account = props.account();
    return account?.accountName.trim() || account?.accountEmail.trim() || "Account";
  });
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
  // The list is read at sign-in. Until the Service answers it is absent, and Tasks stays: only an
  // account that is known to have no Workspace goes without. A mention proves one joined since.
  const tasks = computed(() => mentionWaits() || props.bots()?.workspaces?.length !== 0);
  const tasksInFront = computed(() => {
    const page = props.page();
    return page.kind === "workspaces" || "address" in page;
  });

  const openSettings = () =>
    props.actions.openSettings(
      // Someone waits at the other device, so that comes first.
      deviceNotice() ? "devices" : props.computerNotice() ? "general" : undefined,
    );
  const press = () => {
    if (!signedIn()) {
      props.actions.openSettings("account");
      return;
    }
    void popupMenu(accountMenu(props.actions, props.account()?.accountEmail.trim() ?? ""), {
      menuId: "sidebar-account",
    });
  };

  return (
    <View testID="sidebar-footer" class="mt-2 h-[30px] shrink-0 flex-row items-center gap-0.5">
      <View class="flex-1 min-w-0 flex-row">
        <View
          testID={signedIn() ? "sidebar-account" : "sidebar-sign-in"}
          role="button"
          accessible={true}
          focusable={true}
          accessibilityLabel={signedIn() ? `${name()}, account` : "Sign in"}
          class={`min-w-0 h-[30px] pl-[9px] pr-2.5 flex-row items-center gap-2 rounded-(--radius-row) corner-squircle hover:bg-fill-hover cursor-default select-none ${signedIn() ? "" : "flex-1"}`}
          onPress={press}
          onKeyDown={(event) => {
            if (event.key === "Enter" || event.key === " ") press();
          }}
        >
          {() =>
            signedIn() ? (
              <View class="w-5 h-5 -mx-0.5 shrink-0 rounded-(--radius-capsule) bg-fill-strong items-center justify-center">
                <Text class="text-[10px] font-semibold text-fg select-none">
                  {() => name().slice(0, 1).toUpperCase()}
                </Text>
              </View>
            ) : (
              <Icon name="user-circle" size="md" tone="muted" />
            )
          }
          <Text class="min-w-0 text-(--text-body) text-fg select-none truncate">
            {() => (signedIn() ? name() : "Sign in")}
          </Text>
        </View>
      </View>
      {() =>
        signedIn() && tasks() ? (
          <View class="relative shrink-0">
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
