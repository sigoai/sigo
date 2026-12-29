import { useStore } from "@sigo/state/react";
import type { TerminalReference } from "@sigo/terminals/contract";
import type { Workspace } from "@sigo/workspaces/contract";
import { useEffect, useEffectEvent, useState } from "react";
import { Alert, StyleSheet, View } from "react-native";

import type { SelectedBotRef } from "../bots/bots-list-screen.tsx";
import { HomeTabs, type HomeTab } from "../home-tabs.tsx";
import { accountInboxesStore } from "../inbox/account-inboxes-store.ts";
import type { InboxVerification, InlineQuickReply } from "../inbox/inbox-screen.tsx";
import type { TerminalPlace } from "../terminal-link.ts";
import { Callout, FormScrollView, LoadingPanel } from "../ui/index.ts";
import type { TaskTarget } from "../workspaces/task-mentions.ts";
import type {
  MobileJoinViewerSummary,
  MobileWorkspaceJoinTarget,
} from "../workspaces/workspace-join-state.ts";
import { DeviceConfirmScreen } from "./device-confirm.tsx";
import { serviceProblemText, ServiceSwitch } from "./service-switch.tsx";
import type { SpacePageTarget } from "./space-target.ts";
import { selectSpacesFilter, spacesFilterStore } from "./spaces-filter.ts";
import { SpacesHome, type IndexedSpace } from "./spaces-home.tsx";
import { useAccount } from "./use-account.ts";
import type { Computer } from "./use-computers.ts";
import { WelcomeScreen } from "./welcome-screen.tsx";

/** Focused computer: either selected from Settings / search or paired via QR code. */
export type OpenedComputer = Pick<Computer, "id" | "name">;

/**
 * Home screen: shows Welcome and sign-in when signed out; when signed in shows Inbox / Bots / Spaces tabs.
 * Spaces shows all computers' real Spaces directly on one page (IOSSpaces); Account actions live in Settings -> Account.
 */
export function AccountHome({
  service,
  split,
  selected,
  selectedBot,
  currentEnvironmentId,
  viewed,
  onInlineReply,
  active,
  spacesActive,
  inboxActive,
  networkEpoch = 0,
  spacesOpen,
  onSpacesOpen,
  tab,
  onTab,
  verification,
  initialComputer,
  onOpenSpace,
  onOpenTerminal,
  onOpenBot,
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
  /** Wide window (iPad split view): Home is a sidebar instead of bottom tabs. */
  split: boolean;
  /** Terminal highlighted in the sidebar. */
  selected: TerminalReference | undefined;
  /** Bot highlighted in the iPad sidebar. */
  selectedBot: SelectedBotRef | undefined;
  currentEnvironmentId?: string | undefined;
  viewed: TerminalReference | undefined;
  /** Opens Quick reply inline in the right pane on wide windows. */
  onInlineReply: ((reply: InlineQuickReply) => void) | undefined;
  /** App is in the foreground. */
  active: boolean;
  /** Spaces is currently visible and app is foregrounded; when false, Environment directory projection stream and layouts pause. */
  spacesActive: boolean;
  inboxActive: boolean;
  /** Network recovery counter: triggers immediate reconnection of the Environment projection stream upon recovery. */
  networkEpoch?: number | undefined;
  /** Expansion state of the Spaces section in wide windows (iPad); held by the shell so polling stops when collapsed (SIGO-195 review A9). */
  spacesOpen: boolean;
  onSpacesOpen: (open: boolean) => void;
  tab: HomeTab;
  onTab: (tab: HomeTab) => void;
  /** Request carried from tapping a push notification that should be verified first. */
  verification: InboxVerification | undefined;
  /** Computer prioritized immediately after QR pairing completes. */
  initialComputer?: OpenedComputer | undefined;
  /** Push IOSSpaceDetail onto the navigation stack. */
  onOpenSpace: (target: SpacePageTarget) => void;
  /**
   * `viaInbox`: opened from Inbox so the Terminal screen prompts to verify the request first;
   * `title`: known Terminal title; `place`: real working directory and computer name for the Terminal screen subtitle.
   */
  onOpenTerminal: (
    reference: TerminalReference,
    viaInbox: boolean,
    title?: string,
    place?: TerminalPlace,
  ) => void;
  /** Open a Bot conversation (full-screen on phone, right pane on iPad). */
  onOpenBot: (ref: SelectedBotRef) => void;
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
  const inboxes = useStore(accountInboxesStore, (value) => value);
  const [focusedComputer, setFocusedComputer] = useState<OpenedComputer | undefined>(
    initialComputer,
  );
  const spacesFilter = useStore(spacesFilterStore, (value) => value);
  // The phone asks for access only to the computer in front, so the one that is chosen has to be that.
  const chosenComputer =
    !split && spacesFilter.kind === "computer" ? spacesFilter.id : focusedComputer?.id;
  const [confirmingDevice, setConfirmingDevice] = useState(false);
  const [spacesByComputer, setSpacesByComputer] = useState<Record<string, readonly IndexedSpace[]>>(
    {},
  );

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

  const handleSpacesIndex = useEffectEvent(
    (environmentId: string, spaces: readonly IndexedSpace[]) => {
      setSpacesByComputer((current) => {
        if (spaces.length === 0) {
          if (!(environmentId in current)) return current;
          const next = { ...current };
          delete next[environmentId];
          return next;
        }
        return { ...current, [environmentId]: spaces };
      });
    },
  );

  async function signOut() {
    try {
      await leaveAccount();
    } catch {
      Alert.alert("Could not sign out", "Check your connection and try again.");
    }
  }

  const indexedSpaces = Object.values(spacesByComputer).flat();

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
      currentEnvironmentId={currentEnvironmentId ?? (spacesActive ? chosenComputer : undefined)}
      viewed={viewed}
      onInlineReply={onInlineReply}
      active={active}
      inboxActive={inboxActive}
      spacesOpen={spacesOpen}
      onSpacesOpen={onSpacesOpen}
      tab={tab}
      onTab={onTab}
      verification={verification}
      openSpace={onOpenSpace}
      openTerminal={(reference, title, place) => onOpenTerminal(reference, true, title, place)}
      openBot={onOpenBot}
      showInSpaces={(opened) => {
        setConfirmingDevice(false);
        setFocusedComputer(opened);
        if (!split) selectSpacesFilter({ kind: "computer", id: opened.id });
        // The iPad sidebar has no tabs: a collapsed Spaces section has to open to show the computer.
        if (split) onSpacesOpen(true);
        onTab("spaces");
      }}
      account={{ name: state.name, email: state.email }}
      onConfirmDevice={() => {
        setConfirmingDevice(true);
        if (split) onSpacesOpen(true);
        else onTab("spaces");
      }}
      onSignOut={() => void signOut()}
      onDeleteAccount={account.deleteAccount}
      onExpired={account.reload}
      activeWorkspace={activeWorkspace}
      onWorkspaceJoined={onWorkspaceJoined}
      onOpenTask={onOpenTask}
      onOpenWorkspaceJoin={onOpenWorkspaceJoin}
      onActiveWorkspaceRemoved={onActiveWorkspaceRemoved}
      indexedSpaces={indexedSpaces}
      spacesBack={
        confirmingDevice
          ? { title: "Spaces", onPress: () => setConfirmingDevice(false) }
          : undefined
      }
      spacesNode={
        confirmingDevice ? (
          <View style={split ? styles.sidebarScreen : styles.screen}>
            <DeviceConfirmScreen
              service={service}
              accountName={state.name}
              onDone={() => setConfirmingDevice(false)}
            />
          </View>
        ) : (
          <View style={split ? styles.sidebarScreen : styles.screen}>
            <SpacesHome
              service={service}
              accountName={state.name}
              tree={split}
              inboxes={inboxes}
              active={spacesActive}
              terminalEnvironmentId={selected?.environmentId}
              networkEpoch={networkEpoch}
              focusedComputerId={focusedComputer?.id}
              onConfirmDevice={() => setConfirmingDevice(true)}
              onOpenSpace={onOpenSpace}
              onOpenTerminal={(reference, title, place) =>
                onOpenTerminal(reference, false, title, place)
              }
              onExpired={account.reload}
              onSpacesIndex={handleSpacesIndex}
            />
          </View>
        )
      }
    />
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  sidebarScreen: { flexGrow: 1, flexShrink: 1 },
});
