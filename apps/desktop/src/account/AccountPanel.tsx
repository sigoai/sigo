import { type Accessor, type JSX, signal, Text, View } from "nsh";
import { type AccountSnapshot, SigoAccount } from "sigo-native";

import { Icon, SettingsButton, SettingsField, SettingsInput } from "../ui/index.ts";
import {
  formatAccountSource,
  formatCliLinkedNotice,
  formatFailureDescription,
} from "./account-format.ts";
import { signOut } from "./sign-out.ts";

export interface AccountPanelProps {
  readonly account: Accessor<AccountSnapshot>;
}

/** Rust projects what went wrong onto the snapshot, so a rejected call has nothing to add. */
function send(intent: Promise<unknown>) {
  intent.catch(() => {});
}

/**
 * Who you are, or how to sign in (`DeskAccount.dc.html`, Decision 0167). This is the only place to
 * sign in. It renders `SigoAccount` snapshots and never holds a credential.
 */
export function AccountPanel(props: AccountPanelProps) {
  const editingServer = signal(false);
  const serverAddress = signal("");

  async function continueWithServer() {
    try {
      await SigoAccount.switchServiceOrigin(serverAddress());
      editingServer.set(false);
    } catch {
      // `serviceSwitchError` on the snapshot says why, under the field.
    }
  }

  function editServer() {
    const { official, serviceOrigin } = props.account();
    serverAddress.set(official ? "" : serviceOrigin);
    send(SigoAccount.clearServiceSwitchError());
    editingServer.set(true);
  }

  function useOfficialServer() {
    editingServer.set(false);
    send(
      props.account().official
        ? SigoAccount.clearServiceSwitchError()
        : SigoAccount.restoreOfficialServer(),
    );
  }

  return (
    <View testID="desktop-account-panel" class="flex-col gap-[26px]">
      {() => {
        const account = props.account();
        if (account.phase === "signedIn") {
          return (
            <Who
              testID="desktop-account-signed-in"
              face={
                <Text class="text-[17px] font-semibold text-fg select-none">
                  {account.accountName.trim().slice(0, 1).toUpperCase()}
                </Text>
              }
              name={account.accountName}
              detail={formatAccountSource(account)}
            >
              <SettingsButton
                testID="desktop-account-sign-out"
                label="Sign out"
                onPress={() => send(signOut())}
              />
            </Who>
          );
        }
        if (account.phase === "signingIn") {
          return (
            <>
              <Who
                testID="desktop-account-signing-in"
                name="Finish in your browser"
                detail={
                  account.failureCode
                    ? formatFailureDescription(account.failureCode)
                    : "Come back here when you're done"
                }
                failed={account.failureCode !== ""}
              />
              <View class="flex-row gap-2.5 ml-[58px]">
                <View class="-ml-[9px]">
                  <SettingsButton
                    inset
                    testID="desktop-account-open-browser-again"
                    label="Open the browser again"
                    onPress={() => send(SigoAccount.openBrowserAgain())}
                  />
                </View>
                <SettingsButton
                  inset
                  testID="desktop-account-cancel-sign-in"
                  label="Cancel"
                  onPress={() => send(SigoAccount.cancelSignIn())}
                />
              </View>
            </>
          );
        }

        const failed = account.phase === "failed";
        const linked = account.linkedNoticeServer !== "" || account.linkedNoticeAccount !== "";
        return (
          <>
            <Who
              testID="desktop-account-signed-out"
              name="Not signed in"
              detail={
                failed
                  ? formatFailureDescription(account.failureCode)
                  : linked
                    ? formatCliLinkedNotice(account.linkedNoticeAccount)
                    : "Sign in to use Bots and reach your computers from anywhere"
              }
              failed={failed}
            />
            {() =>
              editingServer() ? (
                serverForm(account.serviceSwitchError)
              ) : (
                <View class="flex-row gap-2.5 ml-[58px]">
                  <SettingsButton
                    testID="desktop-account-sign-in"
                    variant="primary"
                    label={failed ? "Try again" : "Sign in"}
                    onPress={() => send(SigoAccount.signIn())}
                  />
                  <SettingsButton
                    inset
                    testID="desktop-account-switch-server-trigger"
                    label={account.official ? "Use your own server" : account.serverHost}
                    accessibilityLabel={
                      account.official
                        ? "Use your own server"
                        : `Server ${account.serverHost}. Change it`
                    }
                    onPress={editServer}
                  />
                </View>
              )
            }
          </>
        );
      }}
    </View>
  );

  function serverForm(error: string) {
    return (
      <>
        <SettingsField
          label="Server address"
          helper="Starts with https:// and has no path"
          error={error || undefined}
          errorTestID="desktop-account-server-error"
        >
          <SettingsInput
            testID="desktop-account-server-input"
            autoFocus
            submitBehavior="submit"
            value={serverAddress()}
            placeholder="https://sigo.example.com"
            accessibilityLabel="Server address"
            onChange={({ value }) => serverAddress.set(value)}
            onSubmit={() => void continueWithServer()}
          />
        </SettingsField>
        <View class="flex-row gap-2.5">
          <SettingsButton
            testID="desktop-account-server-continue"
            variant="primary"
            label="Continue"
            onPress={() => void continueWithServer()}
          />
          <SettingsButton
            inset
            testID="desktop-account-use-official"
            label="Use the official server"
            onPress={useOfficialServer}
          />
        </View>
      </>
    );
  }
}

/** A face, a name, and one line about them. */
function Who(props: {
  readonly testID: string;
  readonly face?: JSX.Element;
  readonly name: string;
  readonly detail: string;
  readonly failed?: boolean;
  readonly children?: JSX.Element;
}) {
  return (
    <View testID={props.testID} class="flex-row items-center gap-3.5 pt-1 pb-0.5">
      <View class="w-11 h-11 shrink-0 items-center justify-center rounded-(--radius-capsule) bg-fill-strong">
        {props.face ?? <Icon name="user" size="lg" />}
      </View>
      <View class="flex-1 min-w-0 flex-col gap-0.5" role={props.failed ? "alert" : "status"}>
        <Text class="text-[15px] leading-[20px] font-semibold text-fg">{props.name}</Text>
        <Text class={`text-(--text-body) ${props.failed ? "text-danger" : "text-fg-subtle"}`}>
          {props.detail}
        </Text>
      </View>
      {props.children}
    </View>
  );
}
