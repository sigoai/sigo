import { type Accessor, computed, Text, View } from "nsh";
import type { SidebarBotsSliceVm } from "sigo-native";

import { Icon, IconButton } from "../ui/index.ts";

export interface SidebarFooterProps {
  readonly slice: Accessor<SidebarBotsSliceVm>;
  readonly activeRoute?: Accessor<string>;
  readonly onOpenWorkspaces: () => void;
  readonly onOpenAddPhone: () => void;
  readonly onOpenAccountAndDevices: () => void;
  readonly onOpenSettings: () => void;
  readonly computerNotice?: Accessor<boolean>;
  readonly onOpenComputer?: () => void;
}

/**
 * Auth-aware native sidebar Footer (`DeskShell.dc.html`, Decisions 0054 / 0069, `SIGO-1106`).
 *
 * - Signed in (52px): left `Workspaces` (highlighted when selected, opens Web surface) + right
 *   `Add phone` and `Settings` (with red dot when degraded module / pending device approval).
 * - Signed out (60px): left `Add phone` row + right `Account and devices` (with attention red
 *   dot) and `Settings`.
 * - `Settings` and `Add phone` wire to the `SIGO-1104` placeholder callbacks until `SIGO-1119`
 *   swaps in the native dialogs.
 */
export function SidebarFooter(props: SidebarFooterProps) {
  const workspacesActive = computed(() => {
    const route = props.activeRoute?.() ?? "";
    return route.startsWith("/?workspaces");
  });
  const needsAttention = () => props.computerNotice?.() || props.slice().footerAttentionDot;
  const openSettings = () => {
    if (props.computerNotice?.() && props.onOpenComputer) {
      props.onOpenComputer();
    } else if (props.slice().footerAttentionDot) {
      props.onOpenAccountAndDevices();
    } else {
      props.onOpenSettings();
    }
  };

  return (
    <>
      {() => {
        const s = props.slice();
        if (s.signedIn) {
          return (
            <View
              testID="sidebar-footer-signed-in"
              role="region"
              accessibilityLabel="Sidebar footer"
              class="h-[52px] px-3 flex-row items-center gap-0.5 shrink-0"
            >
              <View role="group" accessibilityLabel="Labs" class="flex-row items-center gap-0.5">
                {() =>
                  props.slice().hasWorkspacesEntry ? (
                    <View
                      testID="sidebar-footer-workspaces"
                      role="button"
                      accessibilityLabel="Workspaces"
                      class={
                        workspacesActive()
                          ? "w-[30px] h-[30px] items-center justify-center bg-fill-selected rounded-(--radius-capsule) cursor-default select-none"
                          : "w-[30px] h-[30px] items-center justify-center hover:bg-fill-hover rounded-(--radius-capsule) cursor-default select-none"
                      }
                      onPress={props.onOpenWorkspaces}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" || event.key === " ") {
                          props.onOpenWorkspaces();
                        }
                      }}
                    >
                      <Icon
                        name="columns-2"
                        size="sm"
                        tone={workspacesActive() ? "default" : "muted"}
                      />
                    </View>
                  ) : null
                }
              </View>
              <View class="flex-1" />
              <IconButton
                testID="sidebar-footer-add-phone"
                icon="smartphone"
                size="md"
                variant="ghost"
                accessibilityLabel="Add phone"
                onPress={props.onOpenAddPhone}
              />
              <View class="relative">
                <IconButton
                  testID="desk-sidebar-settings-button"
                  icon="settings"
                  size="md"
                  variant="ghost"
                  accessibilityLabel="Settings"
                  onPress={openSettings}
                />
                {() =>
                  needsAttention() ? (
                    <View
                      testID="sidebar-footer-settings-dot"
                      accessibilityLabel={
                        props.computerNotice?.()
                          ? "This computer needs attention"
                          : "Account and devices needs attention"
                      }
                      class="absolute top-[4px] right-[4px] w-[8px] h-[8px] rounded-(--radius-capsule) bg-status-attention"
                      style={{ pointerEvents: "none" }}
                    />
                  ) : null
                }
              </View>
            </View>
          );
        }

        return (
          <View
            testID="sidebar-footer-signed-out"
            role="region"
            accessibilityLabel="Sidebar footer"
            class="h-[60px] pl-2.5 pr-3 flex-row items-center gap-1 shrink-0"
          >
            <View
              testID="sidebar-footer-add-phone"
              role="button"
              accessibilityLabel="Add phone"
              class="flex-1 h-[30px] px-2 flex-row items-center gap-2 hover:bg-fill-hover rounded-(--radius-row) corner-squircle cursor-default select-none"
              onPress={props.onOpenAddPhone}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") {
                  props.onOpenAddPhone();
                }
              }}
            >
              <View class="w-[18px] shrink-0 items-center justify-center">
                <Icon name="smartphone" size="sm" tone="muted" />
              </View>
              <Text class="flex-1 text-(--text-body) text-fg-muted select-none">Add phone</Text>
            </View>
            <View class="relative">
              <IconButton
                testID="sidebar-footer-account"
                icon="user"
                size="md"
                variant="ghost"
                accessibilityLabel="Account and devices"
                onPress={props.onOpenAccountAndDevices}
              />
              <View
                testID="sidebar-footer-account-dot"
                accessibilityLabel="Sign in to Sigo"
                class="absolute top-[4px] right-[4px] w-[8px] h-[8px] rounded-(--radius-capsule) bg-status-attention"
                style={{ pointerEvents: "none" }}
              />
            </View>
            <View class="relative">
              <IconButton
                testID="desk-sidebar-settings-button"
                icon="settings"
                size="md"
                variant="ghost"
                accessibilityLabel="Settings"
                onPress={openSettings}
              />
              {() =>
                needsAttention() ? (
                  <View
                    testID="sidebar-footer-settings-dot"
                    accessibilityLabel={
                      props.computerNotice?.()
                        ? "This computer needs attention"
                        : "Account and devices needs attention"
                    }
                    class="absolute top-[4px] right-[4px] w-[8px] h-[8px] rounded-(--radius-capsule) bg-status-attention"
                    style={{ pointerEvents: "none" }}
                  />
                ) : null
              }
            </View>
          </View>
        );
      }}
    </>
  );
}
