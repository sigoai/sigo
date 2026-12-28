import { type Accessor, computed, Text, View } from "nsh";
import type { AccountSnapshot, SidebarBotsSliceVm } from "sigo-native";

import { AttentionDot, Icon, IconButton, type IconName, popupMenu, Tooltip } from "../ui/index.ts";
import type { SidebarActions } from "./sidebar-actions.ts";
import { accountMenu } from "./sidebar-menus.ts";

export interface SidebarAccountRowProps {
  readonly account: Accessor<AccountSnapshot | undefined>;
  readonly bots: Accessor<SidebarBotsSliceVm | undefined>;
  /** Route of the page over the work area, or empty. */
  readonly route: Accessor<string>;
  /** This computer needs attention (decision 0152). */
  readonly computerNotice: Accessor<boolean>;
  /** A new device waits for approval on one of the computers. */
  readonly deviceWaiting: Accessor<boolean>;
  /** Something waits in Workspaces. */
  readonly workspaceWaiting: Accessor<boolean>;
  readonly actions: SidebarActions;
  readonly onOpenWorkspaces: () => void;
  readonly skipNativePopup?: boolean;
}

/**
 * The last row of the sidebar (`DeskShell.dc.html`, decision 0179): who is signed in, with
 * Explainers and Workspaces beside it. Signed out it reads `Sign in`, with Settings beside it.
 */
export function SidebarAccountRow(props: SidebarAccountRowProps) {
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
  const explainers = computed(() => Boolean(props.bots()?.explainer.explainerEntryVisible));
  // The list is read at sign-in. What waits proves a Workspace that came since.
  const workspaces = computed(
    () => props.workspaceWaiting() || (props.bots()?.workspaces.length ?? 0) > 0,
  );

  const openSettings = () =>
    props.actions.openSettings(
      // Someone waits at the other device, so that comes first.
      deviceNotice() ? "devices" : props.computerNotice() ? "general" : undefined,
    );
  const openExplainers = () =>
    props.actions.openPage("explainers", "/?explainers=list", "Explainers");
  const press = () => {
    if (!signedIn()) {
      props.actions.openSettings("account");
      return;
    }
    void popupMenu(
      accountMenu(props.actions, {
        explainers: explainers(),
        onSettings: openSettings,
        onExplainers: openExplainers,
      }),
      { menuId: "sidebar-account", ...(props.skipNativePopup ? { skipNativePopup: true } : {}) },
    );
  };

  const page = (
    label: string,
    icon: IconName,
    prefix: string,
    testID: string,
    onPress: () => void,
    waiting: Accessor<boolean> = () => false,
  ) => {
    const active = computed(() => props.route().startsWith(prefix));
    const says = () => (waiting() ? `${label}, someone waits for you` : label);
    return (
      <View class="relative shrink-0">
        <IconButton
          testID={testID}
          icon={icon}
          iconSize="md"
          tone={active() ? "default" : "subtle"}
          selected={active()}
          class={active() ? "bg-fill-selected" : ""}
          accessibilityLabel={says()}
          tooltip={<Tooltip>{says}</Tooltip>}
          onPress={onPress}
        />
        {() =>
          waiting() ? (
            <AttentionDot
              testID={`${testID}-dot`}
              class="absolute top-0.5 right-0.5"
              accessibilityLabel="Someone waits for you"
            />
          ) : null
        }
      </View>
    );
  };

  return (
    <View testID="sidebar-account" class="mt-2 shrink-0 flex-row items-center gap-0.5">
      <View
        testID="sidebar-account-button"
        role="button"
        accessible={true}
        focusable={true}
        accessibilityLabel={
          signedIn() ? `${name()}${notice() ? ", needs attention" : ""}` : "Sign in"
        }
        class="flex-1 h-[30px] pl-[9px] pr-2.5 flex-row items-center gap-2 rounded-(--radius-row) corner-squircle hover:bg-fill-hover cursor-default select-none"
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
        <Text class="flex-1 text-(--text-body) text-fg select-none truncate">
          {() => (signedIn() ? name() : "Sign in")}
        </Text>
        {() =>
          signedIn() && notice() ? (
            <AttentionDot
              testID="sidebar-account-notice"
              accessibilityLabel={
                props.deviceWaiting()
                  ? "A device waits for approval"
                  : props.computerNotice()
                    ? "This computer needs attention"
                    : "Account and devices needs attention"
              }
            />
          ) : null
        }
      </View>
      {() =>
        signedIn() ? null : (
          <View class="relative">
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
                  accessibilityLabel="This computer needs attention"
                />
              ) : null
            }
          </View>
        )
      }
      {() =>
        explainers()
          ? page("Explainers", "book-open", "/?explainers", "sidebar-explainers", openExplainers)
          : null
      }
      {() =>
        workspaces()
          ? page(
              "Workspaces",
              "layers",
              "/?workspaces",
              "sidebar-workspaces",
              props.onOpenWorkspaces,
              props.workspaceWaiting,
            )
          : null
      }
    </View>
  );
}
