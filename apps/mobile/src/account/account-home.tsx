import type { TerminalReference } from "@sigo/terminals/contract";
import type { Workspace } from "@sigo/workspaces/contract";
import { useEffect, useEffectEvent } from "react";
import { Alert } from "react-native";

import type { SelectedBotRef } from "../bots/bots-list-screen.tsx";
import { HomeTabs, type HomeTab } from "../home-tabs.tsx";
import type { InboxVerification } from "../inbox/use-inbox-verification.ts";
import type { TerminalPlace } from "../terminal-link.ts";
import { LoadingPanel, useSheet } from "../ui/index.ts";
import type { TaskTarget } from "../workspaces/task-waiting.ts";
import type {
  MobileJoinViewerSummary,
  MobileWorkspaceJoinTarget,
} from "../workspaces/workspace-join-state.ts";
import { AccountsSheet, type AccountsActions } from "./accounts-sheet.tsx";
import { useLarkAddress } from "./lark-address.tsx";
import type { NextAccount } from "./switch-account.ts";
import { useAccount } from "./use-account.ts";
import type { Computer } from "./use-computers.ts";
import { UnreachableScreen, WelcomeScreen } from "./welcome-screen.tsx";

/** The computer that was just paired by its QR code. */
export type OpenedComputer = Pick<Computer, "id" | "name">;

/** Welcome and sign-in while signed out, and the tabs after that. */
export function AccountHome({
  service,
  split,
  selected,
  selectedBot,
  currentEnvironmentId,
  viewed,
  active,
  inboxActive,
  networkEpoch = 0,
  tab,
  onTab,
  verification,
  onOpenTerminal,
  onOpenBot,
  onOpenChanges,
  onChangeService,
  onScan,
  onSignedIn,
  onViewerChange,
  activeWorkspace,
  onWorkspaceJoined,
  onOpenTask,
  onOpenWorkspaceJoin,
  onActiveWorkspaceRemoved,
}: {
  service: URL;
  /** Wide window: the list stands beside what is open. */
  split: boolean;
  /** What is open beside the list. */
  selected: TerminalReference | undefined;
  selectedBot: SelectedBotRef | undefined;
  currentEnvironmentId?: string | undefined;
  viewed: TerminalReference | undefined;
  /** App is in the foreground. */
  active: boolean;
  inboxActive: boolean;
  /** Network recovery counter: triggers immediate reconnection of the Environment projection stream upon recovery. */
  networkEpoch?: number | undefined;
  tab: HomeTab;
  onTab: (tab: HomeTab) => void;
  /** Request carried from tapping a push notification that should be verified first. */
  verification: InboxVerification | undefined;
  /** `place`: working directory and computer name for the subtitle of the page. */
  onOpenTerminal: (reference: TerminalReference, title?: string, place?: TerminalPlace) => void;
  onOpenBot: (ref: SelectedBotRef) => void;
  /** The changed files of a Space, read through one of its terminals. */
  onOpenChanges: (reference: TerminalReference, title: string) => void;
  /** Returns false when the choice could not be saved on the phone. */
  onChangeService: (service: URL) => boolean;
  /** "Scan QR code on computer" action on the welcome screen. */
  onScan: () => void;
  /** Notifies the shell when sign-in state changes: while not signed in (welcome, loading, unreachable), iPad renders full-screen instead of split view. */
  onSignedIn: (signedIn: boolean) => void;
  /** Publishes the signed-in Account identity and signOut handler for IOSWorkspaceJoin. */
  onViewerChange?:
    | ((info: { viewer?: MobileJoinViewerSummary; signOut: () => Promise<void> }) => void)
    | undefined;
  activeWorkspace?: { readonly id: string; readonly name: string } | undefined;
  onWorkspaceJoined?: ((space: Workspace) => void) | undefined;
  onOpenTask?: ((target: TaskTarget) => void) | undefined;
  onOpenWorkspaceJoin?: ((target: MobileWorkspaceJoinTarget) => void) | undefined;
  onActiveWorkspaceRemoved?: ((workspaceName: string) => void) | undefined;
}) {
  const account = useAccount(service);
  const accountsSheet = useSheet<() => void>();
  const accounts: AccountsActions = {
    user: account.user,
    others: account.others,
    onSwitch: (next) => void switchTo(next),
    onScan,
  };

  async function switchTo(next: NextAccount) {
    try {
      await account.switchTo(next);
    } catch {
      Alert.alert("Could not switch account", "Try again.");
    }
  }

  const lark = useLarkAddress(service, (next) => void switchTo(next));
  const { state } = account;
  const signedIn = state.kind === "signed_in";
  const viewerEmail = state.kind === "signed_in" ? state.email : undefined;
  const viewerName = state.kind === "signed_in" ? state.name : undefined;
  const reportSignedIn = useEffectEvent(onSignedIn);
  async function leaveAccount() {
    const unreached = await account.signOut();
    if (unreached.length > 0)
      Alert.alert(
        "Signed out",
        `Could not reach ${unreached.join(", ")}. This device can no longer connect, but it stays in the device list there until you remove it.`,
      );
  }
  const reportViewer = useEffectEvent((viewer: MobileJoinViewerSummary | undefined) => {
    onViewerChange?.({
      ...(viewer !== undefined && { viewer }),
      signOut: leaveAccount,
    });
  });
  useEffect(() => {
    reportSignedIn(signedIn);
    reportViewer(
      viewerEmail !== undefined && viewerName !== undefined
        ? { email: viewerEmail, name: viewerName }
        : undefined,
    );
    return () => {
      reportSignedIn(false);
      reportViewer(undefined);
    };
  }, [signedIn, viewerEmail, viewerName]);

  async function signOut() {
    try {
      await leaveAccount();
    } catch {
      Alert.alert("Could not sign out", "Check your connection and try again.");
    }
  }

  if (state.kind === "loading") return <LoadingPanel fill label="Loading account" />;
  if (state.kind === "unreachable")
    return (
      <UnreachableScreen
        service={service}
        onRetry={account.reload}
        onChangeService={onChangeService}
      />
    );
  if (state.kind === "signed_out")
    return (
      <>
        <WelcomeScreen
          service={service}
          providers={state.providers}
          serviceProblem={state.problem}
          signingIn={account.signingIn}
          signInProblem={account.signInProblem}
          accountDeleted={account.accountDeleted}
          onLark={state.lark ? () => void lark.open() : undefined}
          onSignIn={(provider) => void account.signIn(provider)}
          onSwitchAccount={
            account.others.length > 0
              ? () =>
                  void accountsSheet.present().then((chosen) => {
                    if (chosen.status === "confirmed") chosen.value();
                  })
              : undefined
          }
          onChangeService={onChangeService}
          onScan={onScan}
        />
        {state.lark && lark.view}
        <AccountsSheet controller={accountsSheet} service={service} {...accounts} />
      </>
    );
  return (
    <HomeTabs
      service={service}
      split={split}
      selected={selected}
      selectedBot={selectedBot}
      currentEnvironmentId={currentEnvironmentId}
      viewed={viewed}
      active={active}
      inboxActive={inboxActive}
      networkEpoch={networkEpoch}
      tab={tab}
      onTab={onTab}
      verification={verification}
      openTerminal={onOpenTerminal}
      openBot={onOpenBot}
      openChanges={onOpenChanges}
      account={{ name: state.name, email: state.email }}
      accounts={accounts}
      onSignOut={() => void signOut()}
      onDeleteAccount={account.deleteAccount}
      onExpired={account.reload}
      activeWorkspace={activeWorkspace}
      onWorkspaceJoined={onWorkspaceJoined}
      onOpenTask={onOpenTask}
      onOpenWorkspaceJoin={onOpenWorkspaceJoin}
      onActiveWorkspaceRemoved={onActiveWorkspaceRemoved}
    />
  );
}
