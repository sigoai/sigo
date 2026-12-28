import { type Accessor, computed, Text, View } from "nsh";
import type { AccountSnapshot, SidebarBotsSliceVm } from "sigo-native";

import type { SidebarActions } from "../sidebar/sidebar-actions.ts";
import { AttentionDot, Icon, popupMenu } from "../ui/index.ts";
import { accountMenu } from "./account-menu.ts";
import { NavigationItem } from "./NavigationItem.tsx";

export interface AccountItemsProps {
  readonly account: Accessor<AccountSnapshot | undefined>;
  readonly bots: Accessor<SidebarBotsSliceVm | undefined>;
  /** This computer needs attention (decision 0152). */
  readonly computerNotice: Accessor<boolean>;
  /** A new device waits for approval on one of the computers. */
  readonly deviceWaiting: Accessor<boolean>;
  readonly actions: Pick<SidebarActions, "openSettings" | "signOut">;
  readonly skipNativePopup: boolean;
}

/**
 * The foot of the navigation (decision 0227): the account, with Settings in its menu. Signed out it
 * is `Sign in`, and Settings has an icon of its own.
 */
export function AccountItems(props: AccountItemsProps) {
  const signedIn = computed(
    () => props.account()?.phase === "signedIn" || Boolean(props.bots()?.signedIn),
  );
  const name = computed(() => {
    const account = props.account();
    return account?.accountName.trim() || account?.accountEmail.trim() || "Account";
  });
  const devices = computed(
    () => props.deviceWaiting() || Boolean(props.bots()?.footerAttentionDot),
  );
  /** What the red dot says; empty without one. */
  const notice = computed(() => {
    if (props.deviceWaiting()) return "A device waits for approval";
    if (props.computerNotice()) return "This computer needs attention";
    return devices() ? "Account and devices needs attention" : "";
  });
  const openSettings = () =>
    props.actions.openSettings(
      // Someone waits at the other device, so that comes first.
      devices() ? "devices" : props.computerNotice() ? "general" : undefined,
    );
  const says = (label: string) => [label, notice()].filter(Boolean).join(", ");
  const press = () => {
    if (!signedIn()) {
      props.actions.openSettings("account");
      return;
    }
    void popupMenu(accountMenu(name(), props.actions, openSettings), {
      menuId: "account",
      ...(props.skipNativePopup && { skipNativePopup: true }),
    });
  };
  const dot = (testID: string) => () =>
    notice() ? (
      <AttentionDot
        testID={testID}
        class="absolute top-[7px] right-[7px]"
        accessibilityLabel={notice()}
      />
    ) : null;

  return (
    <>
      {() =>
        signedIn() ? null : (
          <NavigationItem
            testID="navigation-settings"
            label={says("Settings")}
            tooltip="Settings ⌘,"
            selected={false}
            onRelease
            onOpen={openSettings}
          >
            <Icon name="nav-settings" size="lg" tone="muted" />
            {dot("navigation-settings-notice")}
          </NavigationItem>
        )
      }
      <NavigationItem
        testID="navigation-account"
        label={signedIn() ? says(`Account: ${name()}`) : "Sign in"}
        tooltip={signedIn() ? name() : "Sign in"}
        selected={false}
        onRelease
        onOpen={press}
      >
        {() =>
          signedIn() ? (
            <View class="w-7 h-7 rounded-(--radius-capsule) bg-fill-strong items-center justify-center">
              <Text class="text-(--text-label) font-semibold text-fg select-none">
                {() => name().slice(0, 1).toUpperCase()}
              </Text>
            </View>
          ) : (
            <Icon name="nav-account" size="lg" tone="muted" />
          )
        }
        {() => (signedIn() ? dot("navigation-account-notice") : null)}
      </NavigationItem>
    </>
  );
}
