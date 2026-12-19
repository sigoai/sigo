import { type Accessor, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { type AccountSnapshot, SigoAccount } from "sigo-native";

import {
  accountVisualTokens,
  formatCliLinkedNotice,
  formatFailureDescription,
  formatServerDescription,
} from "./account-tokens.ts";

export interface AccountPanelProps {
  readonly account: Accessor<AccountSnapshot>;
}

const visualTokens = accountVisualTokens("dark");

/**
 * Native Desktop Account status, sign-in, and inline self-hosted server switch surface aligned
 * with `DeskDevices` (`signedOut`, `signingIn`, `failed`, `cliLinked`, `signedIn`, `DP-040`,
 * `DP-047`, `DP-048`).
 *
 * Strictly renders acyclic snapshots from `SigoAccount` and dispatches typed intents back to Rust;
 * never holds credentials or decides domain state.
 */
export function AccountPanel(props: AccountPanelProps) {
  const editingServer = signal(false);
  const serverAddress = signal("");

  async function submitServerSwitch() {
    try {
      await SigoAccount.switchServiceOrigin(serverAddress());
      editingServer.set(false);
      serverAddress.set("");
    } catch {
      // Inline alert text is projected onto `account().serviceSwitchError` by Rust.
    }
  }

  return (
    <View testID="desktop-account-panel" class="flex flex-col gap-3 rounded-lg p-4">
      <Text testID="desktop-account-heading" class="font-semibold">
        {() => (props.account().phase === "signedIn" ? "Account" : "Not Signed In")}
      </Text>

      {() => {
        const snap = props.account();
        if (snap.phase === "signedIn") {
          return (
            <View testID="desktop-account-signed-in" class="flex flex-col gap-2">
              <Text testID="desktop-account-name" class="font-semibold">
                {snap.accountName}
              </Text>
              <Text testID="desktop-account-email">{snap.accountEmail}</Text>
              <Text testID="desktop-account-server">
                {formatServerDescription(snap.official, snap.serverHost)}
              </Text>
              {snap.canManagePersonalAccessTokens ? (
                <Text testID="desktop-account-pat-link">Personal access tokens</Text>
              ) : null}
              <View
                testID="desktop-account-sign-out"
                role="button"
                class="rounded-md px-3 py-2"
                onPress={() => {
                  void SigoAccount.signOut();
                }}
              >
                <Text>Sign out</Text>
              </View>
            </View>
          );
        }

        if (snap.phase === "signingIn") {
          return (
            <View testID="desktop-account-signing-in" class="flex flex-col gap-2">
              <Text testID="desktop-account-signing-in-title">
                Finish signing in in your browser
              </Text>
              <View class="flex flex-row gap-2">
                <View
                  testID="desktop-account-cancel-sign-in"
                  role="button"
                  class="rounded-md px-3 py-2"
                  onPress={() => {
                    void SigoAccount.cancelSignIn();
                  }}
                >
                  <Text>Cancel</Text>
                </View>
                <View
                  testID="desktop-account-open-browser-again"
                  role="button"
                  class="rounded-md px-3 py-2"
                  onPress={() => {
                    void SigoAccount.openBrowserAgain();
                  }}
                >
                  <Text>Open browser again</Text>
                </View>
              </View>
            </View>
          );
        }

        const isFailed = snap.phase === "failed";
        const hasLinkedNotice =
          snap.linkedNoticeServer.length > 0 || snap.linkedNoticeAccount.length > 0;

        return (
          <View testID="desktop-account-signed-out" class="flex flex-col gap-2">
            <Text testID="desktop-account-state-title">
              {isFailed ? "Sign-in did not finish" : "Get started"}
            </Text>
            <Text testID="desktop-account-state-body">
              {isFailed
                ? formatFailureDescription(snap.failureCode)
                : "Sign in to access your computers and devices."}
            </Text>
            {hasLinkedNotice ? (
              <Text testID="desktop-account-cli-linked-notice">
                {formatCliLinkedNotice(snap.linkedNoticeAccount)}
              </Text>
            ) : null}
            <View
              testID="desktop-account-sign-in"
              role="button"
              class="rounded-md px-3 py-2"
              onPress={() => {
                void SigoAccount.signIn("");
              }}
            >
              <Text>{isFailed ? "Try again" : "Sign in"}</Text>
            </View>
            <Text testID="desktop-account-server-label">Server</Text>
            <Text testID="desktop-account-server">
              {formatServerDescription(snap.official, snap.serverHost)}
            </Text>

            {!editingServer() ? (
              <View
                testID="desktop-account-switch-server-trigger"
                role="button"
                class="rounded-md px-2 py-1"
                onPress={() => {
                  serverAddress.set(snap.official ? "" : snap.serviceOrigin);
                  void SigoAccount.clearServiceSwitchError();
                  editingServer.set(true);
                }}
              >
                <Text>{snap.official ? "Use self-hosted server" : "Change server"}</Text>
              </View>
            ) : (
              <View testID="desktop-account-server-form" class="flex flex-col gap-2">
                <Text testID="desktop-account-server-input-label">Server address</Text>
                <View testID="desktop-account-server-input-wrap">
                  <Input
                    value={serverAddress()}
                    placeholder="https://sigo.example.com"
                    autoFocus
                    submitBehavior="submit"
                    class="px-2 py-1"
                    onChange={({ value }: { value: string }) => {
                      serverAddress.set(value);
                    }}
                    onSubmit={() => {
                      void submitServerSwitch();
                    }}
                  />
                </View>
                {snap.serviceSwitchError.length > 0 ? (
                  <Text
                    testID="desktop-account-server-error"
                    role="alert"
                    style={{ color: visualTokens.danger }}
                  >
                    {snap.serviceSwitchError}
                  </Text>
                ) : null}
                <View class="flex flex-row gap-2">
                  <View
                    testID="desktop-account-server-continue"
                    role="button"
                    class="rounded-md px-3 py-1"
                    onPress={() => {
                      void submitServerSwitch();
                    }}
                  >
                    <Text>Continue</Text>
                  </View>
                  <View
                    testID="desktop-account-server-cancel"
                    role="button"
                    class="rounded-md px-3 py-1"
                    onPress={() => {
                      editingServer.set(false);
                      void SigoAccount.clearServiceSwitchError();
                    }}
                  >
                    <Text>Cancel</Text>
                  </View>
                  {!snap.official ? (
                    <View
                      testID="desktop-account-use-official"
                      role="button"
                      class="rounded-md px-3 py-1"
                      onPress={() => {
                        editingServer.set(false);
                        void SigoAccount.restoreOfficialServer();
                      }}
                    >
                      <Text>Use the official server</Text>
                    </View>
                  ) : null}
                </View>
              </View>
            )}
          </View>
        );
      }}
    </View>
  );
}
