import { type Accessor, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { type AccountSnapshot, type ComputersSnapshot, SigoAccount } from "sigo-native";

import { AccountPanel } from "../account/index.ts";
import { ComputersPanel } from "../computers/index.ts";
import { Button, Icon } from "../ui/index.ts";
import { AddPhoneContent } from "./AddPhoneDialog.tsx";

export interface AccountDevicesSettingsPageProps {
  readonly account?: Accessor<AccountSnapshot>;
  readonly computers?: Accessor<ComputersSnapshot>;
  readonly theme: Accessor<"dark" | "light">;
}

/**
 * Native Account and devices settings page (`DeskDevices.dc.html`, Decision 0158).
 *
 * Composes `AccountPanel`, `ComputersPanel`, device-code approval, inline `AddPhoneContent`
 * expansion (no stacked modal over Settings), and native-confirmed account deletion.
 */
export function AccountDevicesSettingsPage(props: AccountDevicesSettingsPageProps) {
  const addingPhone = signal(false);
  const deviceCode = signal("");
  const actionStatus = signal("");

  async function decideDeviceCode(approve: boolean) {
    const code = deviceCode().trim();
    if (!code) return;
    actionStatus.set("");
    try {
      await SigoAccount.approveDeviceCode(code, approve);
      deviceCode.set("");
      actionStatus.set(approve ? "Device code approved." : "Device code declined.");
    } catch (err) {
      actionStatus.set(err instanceof Error ? err.message : "Could not update device approval.");
    }
  }

  async function handleDeleteAccount() {
    actionStatus.set("");
    try {
      await SigoAccount.deleteAccount();
    } catch (err) {
      actionStatus.set(err instanceof Error ? err.message : "Account deletion cancelled.");
    }
  }

  return (
    <View testID="desk-settings-page-account" class="flex-col gap-5">
      {() => {
        if (addingPhone()) {
          return (
            <View class="rounded-(--radius-card) border border-line-hair overflow-hidden">
              <AddPhoneContent
                inline
                {...(props.account ? { account: props.account } : {})}
                onClose={() => addingPhone.set(false)}
              />
            </View>
          );
        }

        const signedIn = props.account?.().phase === "signedIn";
        return (
          <View class="flex-col gap-5">
            {props.account ? <AccountPanel account={props.account} theme={props.theme} /> : null}

            {signedIn ? (
              <View class="flex-col gap-2">
                <Text class="px-3 text-(--text-body) font-semibold text-fg select-none">
                  Devices
                </Text>
                <View class="rounded-(--radius-card) bg-surface-card border border-line-hair p-3 flex-col gap-3">
                  <View class="flex-row items-center justify-between gap-3">
                    <View class="flex-1 flex-col gap-0.5">
                      <Text class="text-(--text-body) text-fg select-none">Add a phone</Text>
                      <Text class="text-(--text-label) text-fg-muted select-none">
                        Scan a single-use QR code to connect your phone to this account
                      </Text>
                    </View>
                    <Button
                      testID="desk-settings-account-add-phone"
                      variant="secondary"
                      size="sm"
                      icon="smartphone"
                      label="Add phone"
                      accessibilityLabel="Add phone inline"
                      onPress={() => addingPhone.set(true)}
                    />
                  </View>

                  <View class="h-[1px] bg-line-hair" />

                  <View class="flex-col gap-2">
                    <Text class="text-(--text-label) text-fg-muted select-none">
                      Approve a pending device code
                    </Text>
                    <View class="flex-row items-center gap-2">
                      <View class="flex-1 px-2.5 py-1.5 rounded-(--radius-row) bg-fill-regular border border-line-hair">
                        <Input
                          testID="desk-settings-device-code-input"
                          value={deviceCode()}
                          placeholder="Enter verification code"
                          accessibilityLabel="Device verification code"
                          onChange={(event) => deviceCode.set(event.value)}
                        />
                      </View>
                      <Button
                        testID="desk-settings-device-code-approve"
                        variant="primary"
                        size="sm"
                        label="Approve"
                        accessibilityLabel="Approve device code"
                        onPress={() => void decideDeviceCode(true)}
                      />
                      <Button
                        testID="desk-settings-device-code-decline"
                        variant="ghost"
                        size="sm"
                        label="Decline"
                        accessibilityLabel="Decline device code"
                        onPress={() => void decideDeviceCode(false)}
                      />
                    </View>
                  </View>
                </View>
              </View>
            ) : null}

            {props.computers ? (
              <ComputersPanel computers={props.computers} theme={props.theme} />
            ) : null}

            {signedIn ? (
              <View class="flex-col gap-2">
                <Text class="px-3 text-(--text-body) font-semibold text-fg select-none">
                  Danger zone
                </Text>
                <View class="rounded-(--radius-card) bg-surface-card border border-line-hair px-3 py-2.5 flex-row items-center justify-between gap-3">
                  <View class="flex-1 flex-col gap-0.5">
                    <Text class="text-(--text-body) text-fg select-none">Delete account</Text>
                    <Text class="text-(--text-label) text-fg-muted select-none">
                      Permanently deletes your Sigo account after native confirmation
                    </Text>
                  </View>
                  <Button
                    testID="desk-settings-account-delete"
                    variant="danger"
                    size="sm"
                    label="Delete account"
                    accessibilityLabel="Delete Sigo account"
                    onPress={() => void handleDeleteAccount()}
                  />
                </View>
              </View>
            ) : null}

            {() =>
              actionStatus() ? (
                <Text
                  testID="desk-settings-account-status"
                  role="status"
                  class="px-3 text-(--text-label) text-fg-muted select-none"
                >
                  {actionStatus()}
                </Text>
              ) : null
            }
          </View>
        );
      }}
    </View>
  );
}

export interface AccountSectionPlaceholderProps {
  readonly section: "plan" | "models" | "tokens";
  readonly title: string;
  readonly description: string;
  readonly signedIn: Accessor<boolean>;
  readonly onGoToAccount: () => void;
}

/**
 * Clean Stage 5 slot fallback for `Plan and usage`, `Models`, and `Personal access tokens`
 * (`SIGO-1120`), showing sign-in guidance when signed out (Decision 0158).
 */
export function AccountSectionPlaceholder(props: AccountSectionPlaceholderProps) {
  return (
    <View
      testID={`desk-settings-page-${props.section}`}
      class="rounded-(--radius-card) bg-surface-card border border-line-hair p-5 flex-col gap-3"
    >
      {() =>
        props.signedIn() ? (
          <View class="flex-col gap-2">
            <Text class="text-(--text-body-lg) font-semibold text-fg select-none">
              {props.title}
            </Text>
            <Text class="text-(--text-body) text-fg-muted select-none">{props.description}</Text>
          </View>
        ) : (
          <View testID={`desk-settings-signed-out-${props.section}`} class="flex-col gap-3">
            <View class="flex-row items-center gap-2">
              <Icon name="user" size="md" tone="muted" />
              <Text class="text-(--text-body-lg) font-semibold text-fg select-none">
                Sign in to view {props.title}
              </Text>
            </View>
            <Text class="text-(--text-body) text-fg-muted select-none">
              Sign in from Account and devices to manage your cloud plan, models, and tokens.
            </Text>
            <View class="flex-row">
              <Button
                testID={`desk-settings-go-account-${props.section}`}
                variant="primary"
                size="sm"
                label="Open Account and devices"
                accessibilityLabel="Open Account and devices to sign in"
                onPress={props.onGoToAccount}
              />
            </View>
          </View>
        )
      }
    </View>
  );
}
