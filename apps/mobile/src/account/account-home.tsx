import type { TerminalReference } from "@sigo/terminals/contract";
import type { Workspace } from "@sigo/workspaces/contract";
import { useEffect, useEffectEvent, useState } from "react";
import { StyleSheet, View } from "react-native";

import type { SelectedBotRef } from "../bots/bots-list-screen.tsx";
import { HomeTabs, type HomeTab } from "../home-tabs.tsx";
import type { InboxVerification, InlineQuickReply } from "../inbox/inbox-screen.tsx";
import type { TerminalPlace } from "../terminal-link.ts";
import { Button, Callout, FormScrollView, LoadingPanel } from "../ui/index.ts";
import type {
  MobileJoinViewerSummary,
  MobileWorkspaceJoinTarget,
} from "../workspaces/workspace-join-state.ts";
import { ComputersScreen } from "./account-screens.tsx";
import { ComputerScreen } from "./computer-screen.tsx";
import { DeviceConfirmScreen } from "./device-confirm.tsx";
import { serviceProblemText, ServiceSwitch } from "./service-switch.tsx";
import { useAccount } from "./use-account.ts";
import type { Computer } from "./use-computers.ts";
import { WelcomeScreen } from "./welcome-screen.tsx";

/** Opened computer: either tapped from the list or opened directly after scanning a QR code. */
export type OpenedComputer = Pick<Computer, "id" | "name">;

/**
 * Home screen: shows Welcome and sign-in when signed out; when signed in shows Inbox / Spaces bottom tabs.
 * Spaces shows "My computers" and lists Terminals for an online computer; Inbox aggregates agents across all computers in the Account.
 */
export function AccountHome({
  service,
  split,
  selected,
  selectedBot,
  viewed,
  onInlineReply,
  active,
  spacesActive,
  networkEpoch = 0,
  spacesOpen,
  onSpacesOpen,
  tab,
  onTab,
  verification,
  initialComputer,
  onOpenTerminal,
  onOpenBot,
  onChangeService,
  onScan,
  onSignedIn,
  onViewerChange,
  activeWorkspace,
  onWorkspaceJoined,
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
  viewed: TerminalReference | undefined;
  /** Opens Quick reply inline in the right pane on wide windows. */
  onInlineReply: ((reply: InlineQuickReply) => void) | undefined;
  /** App is in the foreground. */
  active: boolean;
  /** Spaces is currently visible and app is foregrounded; when false, Environment directory projection stream and layouts pause. */
  spacesActive: boolean;
  /** Network recovery counter: triggers immediate reconnection of the Environment projection stream upon recovery. */
  networkEpoch?: number | undefined;
  /** Expansion state of the Spaces section in wide windows (iPad); held by the shell so polling stops when collapsed (SIGO-195 review A9). */
  spacesOpen: boolean;
  onSpacesOpen: (open: boolean) => void;
  tab: HomeTab;
  onTab: (tab: HomeTab) => void;
  /** Request carried from tapping a push notification that should be verified first. */
  verification: InboxVerification | undefined;
  /** Computer opened immediately after QR pairing completes. */
  initialComputer?: OpenedComputer | undefined;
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
  onOpenBot: (ref: SelectedBotRef, environmentName: string, online: boolean) => void;
  onChangeService: (service: URL) => void;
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
  onOpenWorkspaceJoin?: ((target: MobileWorkspaceJoinTarget) => void) | undefined;
  onActiveWorkspaceRemoved?: ((workspaceName: string) => void) | undefined;
}) {
  const account = useAccount(service);
  const [computer, setComputer] = useState<OpenedComputer | undefined>(initialComputer);
  const [confirmingDevice, setConfirmingDevice] = useState(false);

  const { state } = account;
  const signedIn = state.kind === "signed_in";
  const viewerEmail = state.kind === "signed_in" ? state.email : undefined;
  const viewerName = state.kind === "signed_in" ? state.name : undefined;
  const reportSignedIn = useEffectEvent(onSignedIn);
  const reportViewer = useEffectEvent((viewer: MobileJoinViewerSummary | undefined) => {
    onViewerChange?.({
      ...(viewer !== undefined && { viewer }),
      signOut: account.signOut,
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
  /** Back from an opened computer or device confirmation to `My computers`. */
  const closeSpacesChild =
    confirmingDevice || computer
      ? () => {
          setConfirmingDevice(false);
          setComputer(undefined);
        }
      : undefined;
  /** iPad sidebar has no native bar yet (SIGO-663), so it keeps the in-content back button. */
  const inContentBack = split && closeSpacesChild !== undefined && (
    <View style={styles.back}>
      <Button size="small" variant="secondary" onPress={closeSpacesChild}>
        My computers
      </Button>
    </View>
  );
  if (state.kind === "loading") return <LoadingPanel label="Loading account" />;
  if (state.kind === "unavailable")
    return (
      <FormScrollView className="bg-surface-grouped" contentContainerClassName="p-4 gap-3">
        <Callout
          tone="destructive"
          alert
          testID="service-unavailable"
          action={{ label: "Retry", onPress: account.reload }}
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
      viewed={viewed}
      onInlineReply={onInlineReply}
      active={active}
      spacesOpen={spacesOpen}
      onSpacesOpen={onSpacesOpen}
      tab={tab}
      onTab={onTab}
      verification={verification}
      openTerminal={(reference, title, place) => onOpenTerminal(reference, true, title, place)}
      openBot={onOpenBot}
      showInSpaces={(opened) => {
        setConfirmingDevice(false);
        setComputer(opened);
        onTab("spaces");
      }}
      account={{ name: state.name, email: state.email }}
      onOpenAccount={() => {
        setConfirmingDevice(false);
        setComputer(undefined);
        onTab("spaces");
      }}
      onConfirmDevice={() => {
        setComputer(undefined);
        setConfirmingDevice(true);
        if (split) onSpacesOpen(true);
        else onTab("spaces");
      }}
      onExpired={account.reload}
      activeWorkspace={activeWorkspace}
      onWorkspaceJoined={onWorkspaceJoined}
      onOpenWorkspaceJoin={onOpenWorkspaceJoin}
      onActiveWorkspaceRemoved={onActiveWorkspaceRemoved}
      // Phone: the in-tab back lives in the Spaces native bar (SIGO-660).
      spacesBack={
        !split && closeSpacesChild !== undefined
          ? { title: "My computers", onPress: closeSpacesChild }
          : undefined
      }
      spaces={
        confirmingDevice ? (
          <View style={split ? styles.sidebarScreen : styles.screen}>
            {inContentBack}
            <DeviceConfirmScreen
              service={service}
              accountName={state.name}
              onDone={() => setConfirmingDevice(false)}
            />
          </View>
        ) : computer ? (
          <View style={split ? styles.sidebarScreen : styles.screen}>
            {inContentBack}
            <ComputerScreen
              service={service}
              environmentId={computer.id}
              computerName={computer.name}
              active={spacesActive}
              networkEpoch={networkEpoch}
              onLeave={() => setComputer(undefined)}
              onOpenTerminal={(reference, title, place) =>
                onOpenTerminal(reference, false, title, place)
              }
            />
          </View>
        ) : (
          <ComputersScreen
            service={service}
            name={state.name}
            email={state.email}
            onOpen={setComputer}
            onConfirmDevice={() => setConfirmingDevice(true)}
            onSignOut={() => void account.signOut()}
            onDelete={account.deleteAccount}
            onExpired={account.reload}
          />
        )
      }
    />
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  sidebarScreen: { flexGrow: 1, flexShrink: 1 },
  back: { flexDirection: "row", paddingHorizontal: 16, paddingBottom: 8 },
});
