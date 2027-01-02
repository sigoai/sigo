import { signOutDeletes } from "@sigo/bots/contract";
import type { TerminalReference } from "@sigo/terminals/contract";
import { useEffect, useEffectEvent, useState, type ReactNode } from "react";
import { Alert, Platform } from "react-native";

import { AccountsSheet, type AccountsActions } from "../account/accounts-sheet.tsx";
import { DeviceConfirmScreen } from "../account/device-confirm.tsx";
import { SpacesScrollContext } from "../account/spaces-scroll.tsx";
import type { Computer } from "../account/use-computers.ts";
import { botOutgoing } from "../bots/bot-outgoing.ts";
import { keepingDevice } from "../bots/keeping-device.ts";
import { systemDictationAvailable } from "../dictation/voice-dictation.ts";
import type { ComputerInbox } from "../inbox/account-inbox-feed.ts";
import { useMobilePlatform } from "../platform/theme/themeState.ts";
import { useSheet } from "../ui/index.ts";
import { AccountPage, OpenPage, PlanPage, type SettingsAccount } from "./account-pages.tsx";
import { AppearancePage } from "./appearance-page.tsx";
import { KeyboardPage } from "./keyboard-page.tsx";
import { ModelsScreen } from "./models-screen.tsx";
import { openNotificationSettings, useNotificationPermission } from "./notification-status.ts";
import { NotificationsPage } from "./notifications-page.tsx";
import { PaywallScreen } from "./paywall-screen.tsx";
import { SettingsPages, SettingsSheet, SettingsWindow } from "./settings-frames.tsx";
import { parentPage, type SettingsPage } from "./settings-page.ts";
import { SignInMethods } from "./sign-in-methods.tsx";
import { useMobileCloudUsage } from "./use-mobile-cloud-usage.ts";
import { useQuietOnMac } from "./use-quiet-on-mac.ts";

export interface SettingsScreenProps {
  readonly service: URL;
  readonly account: SettingsAccount;
  readonly computers: readonly Computer[] | undefined;
  readonly inboxes: readonly ComputerInbox[];
  readonly onDone: () => void;
  readonly onOpenTerminal?: ((reference: TerminalReference, title?: string) => void) | undefined;
  /** The other accounts on this phone, and what can be done with them. */
  readonly accounts: AccountsActions;
  readonly onSignOut?: (() => void) | undefined;
  readonly onDeleteAccount?: (() => Promise<void>) | undefined;
  /** The list stands beside what is open (from 740 wide). On iOS, Settings is then the window of Desktop. */
  readonly split?: boolean;
  /** The page to start with, for a search result that leads to one. Back goes to its parent. */
  readonly initialPage?: SettingsPage;
}

async function allowNotifications() {
  try {
    await openNotificationSettings();
  } catch {
    Alert.alert(
      "Could not open notification settings",
      "Open the system settings and allow notifications for Sigo.",
    );
  }
}

/** Settings of the phone (board IOSSettings, decision 0236): the pages, in the frame that the screen has room for. */
export function SettingsScreen({
  split = false,
  initialPage = "open",
  ...props
}: SettingsScreenProps) {
  const [page, setPage] = useState<SettingsPage>(initialPage);
  const android = useMobilePlatform() === "android";
  if (!android && !split) return <PhoneSettings {...props} page={page} onPage={setPage} />;

  const Frame = android ? SettingsPages : SettingsWindow;
  function leave(after?: () => void) {
    props.onDone();
    after?.();
  }
  return (
    <SettingsContent
      {...props}
      android={android}
      window={!android}
      onPage={setPage}
      onLeave={leave}
    >
      {(render) => (
        <Frame account={props.account} page={page} onPage={setPage} onClose={() => leave()}>
          {render}
        </Frame>
      )}
    </SettingsContent>
  );
}

type ContentProps = Omit<SettingsScreenProps, "split" | "initialPage">;

/** The sheet leaves the screen first; what was asked for (sign out, a terminal) follows it. */
function PhoneSettings({
  page,
  onPage,
  ...props
}: ContentProps & {
  readonly page: SettingsPage;
  readonly onPage: (page: SettingsPage) => void;
}) {
  const sheet = useSheet<() => void>();
  const closed = useEffectEvent((after?: () => void) => {
    props.onDone();
    after?.();
  });
  useEffect(() => {
    let mounted = true;
    void sheet.present().then((outcome) => {
      // Unfolding a phone swaps the sheet for the window: that is not a close.
      if (mounted) closed(outcome.status === "confirmed" ? outcome.value : undefined);
    });
    return () => {
      mounted = false;
    };
  }, [sheet]);

  function leave(after?: () => void) {
    if (after) sheet.confirm(after);
    else sheet.cancel();
  }
  return (
    <SettingsContent {...props} android={false} window={false} onPage={onPage} onLeave={leave}>
      {(render) => (
        <SettingsSheet controller={sheet} page={page} onPage={onPage} onClose={() => leave()}>
          {render}
        </SettingsSheet>
      )}
    </SettingsContent>
  );
}

/** Reads what the pages show, and hands the frame a way to draw each of them. */
function SettingsContent({
  service,
  account,
  computers,
  inboxes,
  accounts,
  onOpenTerminal,
  onSignOut,
  onDeleteAccount,
  android,
  window,
  onPage,
  onLeave,
  children,
}: ContentProps & {
  readonly android: boolean;
  readonly window: boolean;
  readonly onPage: (page: SettingsPage) => void;
  readonly onLeave: (after?: () => void) => void;
  readonly children: (render: (page: SettingsPage) => ReactNode) => ReactNode;
}) {
  const permission = useNotificationPermission();
  const quiet = useQuietOnMac(service, computers, inboxes);
  const cloud = useMobileCloudUsage(service);
  const [canDictate] = useState(systemDictationAvailable);
  const device = android ? "phone" : Platform.OS === "ios" && Platform.isPad ? "iPad" : "iPhone";

  const accountsSheet = useSheet<() => void>();
  async function switchAccount() {
    const outcome = await accountsSheet.present();
    if (outcome.status !== "confirmed") return;
    const deletes = keptMessagesLine();
    if (deletes === undefined) return onLeave(outcome.value);
    // Another account of the same Service takes the place of this one and of what this phone keeps for it.
    Alert.alert("Switch account?", deletes, [
      { text: "Cancel", style: "cancel" },
      { text: "Switch", style: "destructive", onPress: () => onLeave(outcome.value) },
    ]);
  }
  /** What leaving the account does to the messages that wait on this phone. */
  function keptMessagesLine() {
    return signOutDeletes(botOutgoing.countKept(service.origin), keepingDevice());
  }
  function askSignOut(signOut: () => void) {
    const next = accounts.others[0];
    const goesOn = next
      ? `You go on as ${next.name}.`
      : "Your agents keep running on your computers.";
    const deletes = keptMessagesLine();
    Alert.alert(
      `Sign out of ${account.name}?`,
      deletes === undefined ? goesOn : `${goesOn} ${deletes}`,
      [
        { text: "Cancel", style: "cancel" },
        { text: "Sign out", style: "destructive", onPress: () => onLeave(signOut) },
      ],
    );
  }
  const leaveActions = {
    onSwitch: () => void switchAccount(),
    ...(onSignOut && { onSignOut: () => askSignOut(onSignOut) }),
  };

  // It stands inside the page that opens it, so it comes over that page and not in its place.
  const accountsView = <AccountsSheet controller={accountsSheet} service={service} {...accounts} />;

  function render(page: SettingsPage) {
    const back = () => onPage(parentPage(page) ?? "open");
    switch (page) {
      case "open":
        return (
          <>
            <OpenPage
              service={service}
              account={account}
              usage={cloud.usage}
              usageFailed={cloud.isError}
              permission={permission}
              onOpen={onPage}
              {...leaveActions}
            />
            {accountsView}
          </>
        );
      case "account":
        return (
          <>
            <AccountPage
              service={service}
              account={account}
              usage={cloud.usage}
              window={window}
              accountId={accounts.user?.id}
              onOpen={onPage}
              onDelete={onDeleteAccount}
              {...leaveActions}
            />
            {window && accountsView}
          </>
        );
      case "methods":
        return accounts.user && <SignInMethods service={service} account={accounts.user.id} />;
      case "plan":
        return (
          <PlanPage
            usage={cloud.usage}
            failed={cloud.isError}
            onRetry={() => void cloud.refetch()}
            onCompare={() => onPage("plans")}
          />
        );
      case "plans":
        return <PaywallScreen currentPlan={cloud.usage?.plan ?? "free"} onDone={back} />;
      case "device":
        return (
          <SpacesScrollContext value={ON_PAGE_GROUND}>
            <DeviceConfirmScreen service={service} accountName={account.name} onDone={back} />
          </SpacesScrollContext>
        );
      case "notifications":
        return (
          <NotificationsPage
            permission={permission}
            device={device}
            onAllow={() => void allowNotifications()}
            quiet={quiet.quiet}
            onQuiet={(on) => void quiet.change(on)}
            syncFailed={quiet.failed}
          />
        );
      case "appearance":
        return <AppearancePage />;
      case "keyboard":
        return <KeyboardPage device={device} canDictate={canDictate} />;
      case "models":
        return (
          <ModelsScreen
            service={service}
            computers={computers}
            onOpenTerminal={
              onOpenTerminal && ((...terminal) => onLeave(() => onOpenTerminal(...terminal)))
            }
          />
        );
    }
  }
  return children(render);
}

/** The page's own ground shows through the scroll view of a screen that Settings borrows. */
const ON_PAGE_GROUND = { style: { backgroundColor: "transparent" } };
