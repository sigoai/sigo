import { type Accessor, computed, signal, Text, View } from "nsh";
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
  readonly theme?: "dark" | "light" | Accessor<"dark" | "light">;
}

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
  const tokens = computed(() => {
    const scheme = typeof props.theme === "function" ? props.theme() : props.theme;
    return accountVisualTokens(scheme ?? "dark");
  });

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
    <View
      testID="desktop-account-panel"
      class="flex flex-col gap-3 rounded-lg p-4"
      style={{
        backgroundColor: tokens().surfaceCard,
        borderColor: tokens().lineHair,
        borderWidth: 1,
      }}
    >
      <Text testID="desktop-account-heading" class="font-semibold" style={{ color: tokens().fg }}>
        {() => (props.account().phase === "signedIn" ? "Account" : "Not Signed In")}
      </Text>

      {() => {
        const snap = props.account();
        const t = tokens();
        if (snap.phase === "signedIn") {
          return (
            <View testID="desktop-account-signed-in" class="flex flex-col gap-2">
              <Text testID="desktop-account-name" class="font-semibold" style={{ color: t.fg }}>
                {snap.accountName}
              </Text>
              <Text testID="desktop-account-email" style={{ color: t.fgMuted }}>
                {snap.accountEmail}
              </Text>
              <Text testID="desktop-account-server" style={{ color: t.fgMuted }}>
                {formatServerDescription(snap.official, snap.serverHost)}
              </Text>
              {snap.canManagePersonalAccessTokens ? (
                <Text testID="desktop-account-pat-link" style={{ color: t.fgMuted }}>
                  Personal access tokens
                </Text>
              ) : null}
              <View
                testID="desktop-account-sign-out"
                role="button"
                class="rounded-md px-3 py-2"
                style={{ backgroundColor: t.fillRegular }}
                onPress={() => {
                  void SigoAccount.signOut();
                }}
              >
                <Text style={{ color: t.fg }}>Sign out</Text>
              </View>
            </View>
          );
        }

        if (snap.phase === "signingIn") {
          return (
            <View testID="desktop-account-signing-in" class="flex flex-col gap-2">
              <Text testID="desktop-account-signing-in-title" style={{ color: t.fg }}>
                Finish signing in in your browser
              </Text>
              <View class="flex flex-row gap-2">
                <View
                  testID="desktop-account-cancel-sign-in"
                  role="button"
                  class="rounded-md px-3 py-2"
                  style={{ backgroundColor: t.fillRegular }}
                  onPress={() => {
                    void SigoAccount.cancelSignIn();
                  }}
                >
                  <Text style={{ color: t.fg }}>Cancel</Text>
                </View>
                <View
                  testID="desktop-account-open-browser-again"
                  role="button"
                  class="rounded-md px-3 py-2"
                  style={{ backgroundColor: t.fillSelected }}
                  onPress={() => {
                    void SigoAccount.openBrowserAgain();
                  }}
                >
                  <Text style={{ color: t.fg }}>Open browser again</Text>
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
            <Text testID="desktop-account-state-title" style={{ color: t.fg }}>
              {isFailed ? "Sign-in did not finish" : "Get started"}
            </Text>
            <Text testID="desktop-account-state-body" style={{ color: t.fgMuted }}>
              {isFailed
                ? formatFailureDescription(snap.failureCode)
                : "Sign in to access your computers and devices."}
            </Text>
            {hasLinkedNotice ? (
              <Text testID="desktop-account-cli-linked-notice" style={{ color: t.fgMuted }}>
                {formatCliLinkedNotice(snap.linkedNoticeAccount)}
              </Text>
            ) : null}
            <View
              testID="desktop-account-sign-in"
              role="button"
              class="rounded-md px-3 py-2"
              style={{ backgroundColor: t.fillSelected }}
              onPress={() => {
                void SigoAccount.signIn("");
              }}
            >
              <Text style={{ color: t.fg }}>{isFailed ? "Try again" : "Sign in"}</Text>
            </View>
            <Text testID="desktop-account-server-label" style={{ color: t.fg }}>
              Server
            </Text>
            <Text testID="desktop-account-server" style={{ color: t.fgMuted }}>
              {formatServerDescription(snap.official, snap.serverHost)}
            </Text>

            {!editingServer() ? (
              <View
                testID="desktop-account-switch-server-trigger"
                role="button"
                class="rounded-md px-2 py-1"
                style={{ backgroundColor: t.fillRegular }}
                onPress={() => {
                  serverAddress.set(snap.official ? "" : snap.serviceOrigin);
                  void SigoAccount.clearServiceSwitchError();
                  editingServer.set(true);
                }}
              >
                <Text style={{ color: t.fg }}>
                  {snap.official ? "Use self-hosted server" : "Change server"}
                </Text>
              </View>
            ) : (
              <View testID="desktop-account-server-form" class="flex flex-col gap-2">
                <Text testID="desktop-account-server-input-label" style={{ color: t.fg }}>
                  Server address
                </Text>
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
                    style={{ color: t.danger }}
                  >
                    {snap.serviceSwitchError}
                  </Text>
                ) : null}
                <View class="flex flex-row gap-2">
                  <View
                    testID="desktop-account-server-continue"
                    role="button"
                    class="rounded-md px-3 py-1"
                    style={{ backgroundColor: t.fillSelected }}
                    onPress={() => {
                      void submitServerSwitch();
                    }}
                  >
                    <Text style={{ color: t.fg }}>Continue</Text>
                  </View>
                  <View
                    testID="desktop-account-server-cancel"
                    role="button"
                    class="rounded-md px-3 py-1"
                    style={{ backgroundColor: t.fillRegular }}
                    onPress={() => {
                      editingServer.set(false);
                      void SigoAccount.clearServiceSwitchError();
                    }}
                  >
                    <Text style={{ color: t.fg }}>Cancel</Text>
                  </View>
                  {!snap.official ? (
                    <View
                      testID="desktop-account-use-official"
                      role="button"
                      class="rounded-md px-3 py-1"
                      style={{ backgroundColor: t.fillRegular }}
                      onPress={() => {
                        editingServer.set(false);
                        void SigoAccount.restoreOfficialServer();
                      }}
                    >
                      <Text style={{ color: t.fg }}>Use the official server</Text>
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
