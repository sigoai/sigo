import { type Accessor, cleanup, computed, signal, View } from "nsh";
import { type AccountSnapshot, SigoAccount } from "sigo-native";

import { AccountPanel } from "../account/index.ts";
import {
  openLink,
  SettingsMenuButton,
  SettingsRow,
  SettingsSection,
  showAlertDialog,
} from "../ui/index.ts";
import { formatPlanName } from "./plan-usage-helpers.ts";
import type { DesktopSettingsSection } from "./settings-sections.ts";
import { SettingsPageFrame } from "./SettingsPageFrame.tsx";

export interface AccountSettingsPageProps {
  readonly account?: Accessor<AccountSnapshot>;
  readonly onNavigateSection?: (section: DesktopSettingsSection) => void;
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

/** Who you are, and what belongs to you (`DeskAccount.dc.html`, Decisions 0167 and 0268). */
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
        testID="desk-settings-account-tokens"
        title="Personal access tokens"
        value={summary().tokens?.toString()}
        chevron="page"
        onPress={open("tokens")}
      />
    </SettingsSection>
  );
}
