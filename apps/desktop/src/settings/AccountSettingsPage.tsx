import { type Accessor, cleanup, computed, signal, View } from "nsh";
import {
  type AccountSnapshot,
  type ComputersSnapshot,
  SigoAccount,
  SigoDevices,
  type SigoDevicesModule,
} from "sigo-native";

import { AccountPanel } from "../account/index.ts";
import {
  openLink,
  SettingsButton,
  SettingsMenuButton,
  SettingsNotice,
  SettingsRow,
  SettingsSection,
  showAlertDialog,
} from "../ui/index.ts";
import { deviceName, linkedComputers } from "./owner-devices-format.ts";
import { createOwnerDevicesModel } from "./owner-devices-model.ts";
import { OwnerDecisionFailed } from "./OwnerDecisionFailed.tsx";
import { formatPlanName } from "./plan-usage-helpers.ts";
import type { DesktopSettingsSection } from "./settings-sections.ts";
import { SettingsPageFrame } from "./SettingsPageFrame.tsx";

export interface AccountSettingsPageProps {
  readonly account?: Accessor<AccountSnapshot>;
  readonly computers?: Accessor<ComputersSnapshot>;
  /** False while the Settings window is closed, which pauses refreshing. */
  readonly windowOpen?: Accessor<boolean>;
  readonly onNavigateSection?: (section: DesktopSettingsSection) => void;
  /** Replaced by fixtures; the Host daemon on this computer otherwise. */
  readonly devices?: SigoDevicesModule;
  /** Replaced by fixtures; your account otherwise. */
  readonly summary?: () => Promise<AccountSummary>;
}

/** What the rows say before you open them. A part that couldn't be read stays blank. */
export interface AccountSummary {
  readonly plan?: string;
  readonly tokens?: number;
}

async function readSummary(canListTokens: boolean): Promise<AccountSummary> {
  const [plan, tokens] = await Promise.allSettled([
    SigoAccount.fetchCloudUsage().then(({ plan }) => formatPlanName(plan)),
    canListTokens
      ? SigoAccount.listPersonalAccessTokens().then((tokens) => tokens.length)
      : Promise.reject(new Error("A token can't list tokens")),
  ]);
  return {
    ...(plan.status === "fulfilled" && { plan: plan.value }),
    ...(tokens.status === "fulfilled" && { tokens: tokens.value }),
  };
}

const DELETION_PROBLEMS: Readonly<Record<string, string>> = {
  // oxlint-disable-next-line sigo/terminology -- an outcome the account service returns
  owned_workspaces_require_action:
    "You own Workspaces with other people in them. Transfer or delete those first.",
  stale_session: "To confirm it's you, sign out and in again, then delete your account.",
  apple_revoke_failed: "Apple didn't answer, so your account is still here. Try again later.",
};

async function deleteAccount() {
  let problem: string | undefined;
  try {
    const { outcome } = await SigoAccount.deleteAccount();
    problem = DELETION_PROBLEMS[outcome];
  } catch (error) {
    if (error instanceof Error && error.message.toLowerCase().includes("cancel")) return;
    problem = "Check your network, then try again.";
  }
  if (problem === undefined) return;
  await showAlertDialog({
    title: "Your account wasn't deleted",
    description: problem,
    actions: [{ id: "ok", label: "OK", role: "cancel" }],
  });
}

/** Who you are, and the three things that belong to you (`DeskAccount.dc.html`, Decision 0167). */
export function AccountSettingsPage(props: AccountSettingsPageProps) {
  const signedIn = computed(() => props.account?.().phase === "signedIn");
  return (
    <SettingsPageFrame
      title="Account"
      action={() =>
        signedIn() ? (
          <SettingsMenuButton
            testID="desk-settings-account-more"
            menuId="desk-settings-account-more"
            accessibilityLabel="More"
            items={() => [
              {
                id: "delete-account",
                label: "Delete account…",
                onSelect: () => void deleteAccount(),
              },
            ]}
          />
        ) : null
      }
    >
      <View testID="desk-settings-page-account" class="flex-col gap-[26px]">
        {props.account ? <AccountPanel account={props.account} /> : null}
        {() => (signedIn() ? <YourThings {...props} /> : null)}
      </View>
    </SettingsPageFrame>
  );
}

function YourThings(props: AccountSettingsPageProps) {
  const source = props.devices ?? SigoDevices;
  const { data, actionFailed, busy, decide } = createOwnerDevicesModel(
    source,
    () => props.windowOpen?.() ?? true,
  );
  const unconfirmed = computed(() => (data()?.devices ?? []).filter((d) => !d.confirmed));
  const deviceCount = computed(() => {
    const devices = data()?.devices.length;
    const computers = linkedComputers(props.computers?.()).length;
    return devices === undefined ? undefined : String(devices + computers);
  });
  const summary = signal<AccountSummary>({});
  let disposed = false;
  cleanup(() => {
    disposed = true;
  });
  const read =
    props.summary ?? (() => readSummary(props.account?.().canManagePersonalAccessTokens ?? false));
  void read().then((next) => {
    if (!disposed) summary.set(next);
  });
  const open = (section: DesktopSettingsSection) => () => props.onNavigateSection?.(section);

  return (
    <>
      <OwnerDecisionFailed failed={actionFailed} />
      <Each of={unconfirmed()} key={(device) => device.id}>
        {(device) => (
          <SettingsNotice
            testID={`new-device-${device().id}`}
            title={`${deviceName(device())} just connected. Was that you?`}
          >
            <SettingsButton
              inset
              label="Yes"
              accessibilityLabel={`Yes, ${deviceName(device())} is mine`}
              disabled={busy()}
              onPress={() => void decide(() => source.confirm(device().id))}
            />
            {/* Acts at once. Devices keeps the way back (owner, 2026-12-15). */}
            <SettingsButton
              variant="primary"
              label="No, revoke"
              accessibilityLabel={`No, revoke ${deviceName(device())}`}
              disabled={busy()}
              onPress={() => void decide(() => source.revokeNow(device().id))}
            />
          </SettingsNotice>
        )}
      </Each>
      <SettingsSection>
        {() => {
          const account = props.account?.();
          return account?.credentialSource === "interactiveSession" ? (
            <SettingsRow
              testID="desk-settings-account-methods"
              title="Sign-in methods"
              chevron="page"
              onPress={() =>
                void openLink(
                  account.serviceOrigin + "/v1/account/sign-in-methods/browser",
                  "Sign-in methods",
                )
              }
            />
          ) : null;
        }}
        <SettingsRow
          testID="desk-settings-account-plan"
          title="Plan"
          value={summary().plan}
          chevron="page"
          onPress={open("plan")}
        />
        <SettingsRow
          testID="desk-settings-account-devices"
          title="Devices"
          value={deviceCount()}
          chevron="page"
          onPress={open("devices")}
        />
        <SettingsRow
          testID="desk-settings-account-tokens"
          title="Personal access tokens"
          value={summary().tokens?.toString()}
          chevron="page"
          onPress={open("tokens")}
        />
      </SettingsSection>
    </>
  );
}
