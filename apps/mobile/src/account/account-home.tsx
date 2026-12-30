import type { TerminalReference } from "@sigo/terminals/contract";
import type { Workspace } from "@sigo/workspaces/contract";
import { useEffect, useEffectEvent } from "react";
import { Alert } from "react-native";

import type { SelectedBotRef } from "../bots/bots-list-screen.tsx";
import { HomeTabs, type HomeTab } from "../home-tabs.tsx";
import type { InboxVerification } from "../inbox/use-inbox-verification.ts";
import type { TerminalPlace } from "../terminal-link.ts";
import { Callout, FormScrollView, LoadingPanel } from "../ui/index.ts";
import type { TaskTarget } from "../workspaces/task-waiting.ts";
import type {
  MobileJoinViewerSummary,
  MobileWorkspaceJoinTarget,
} from "../workspaces/workspace-join-state.ts";
import { serviceProblemText, ServiceSwitch } from "./service-switch.tsx";
import { useAccount } from "./use-account.ts";
import type { Computer } from "./use-computers.ts";
import { WelcomeScreen } from "./welcome-screen.tsx";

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

  if (state.kind === "loading") return <LoadingPanel label="Loading account" />;
  if (state.kind === "unavailable")
    return (
      <FormScrollView className="bg-surface-grouped" contentContainerClassName="gap-3 p-4">
        <Callout
          tone="destructive"
          alert
          testID="service-unavailable"
          action={{ label: "Retry", loading: account.checking, onPress: account.reload }}
        >
          {service.host}: {serviceProblemText(state.problem)}
        </Callout>
        <ServiceSwitch service={service} onChange={onChangeService} />
      </FormScrollView>
    );
  if (state.kind === "signed_out")
    return (
      <WelcomeScreen
        service={service}
        providers={state.providers}
        signingIn={account.signingIn}
        signInFailed={account.signInFailed}
        accountDeleted={account.accountDeleted}
        onSignIn={(provider) => void account.signIn(provider)}
        onChangeService={onChangeService}
        onScan={onScan}
      />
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
