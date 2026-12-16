import type { AddDeviceCode } from "@sigo/access/contract";
import { resetServiceAccountQueries } from "@sigo/accounts/headless";
import type { TerminalReference } from "@sigo/terminals/contract";
import { focusManager, onlineManager, useQueryClient } from "@tanstack/react-query";
import { useEffect, useEffectEvent, useState } from "react";
import { Linking, useWindowDimensions } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import type { OpenedComputer } from "./account/account-home.tsx";
import { addThisPhone } from "./account/add-device.ts";
import { PairScreen } from "./account/pair-screen.tsx";
import { spacesPollingActive } from "./account/spaces-activity.ts";
import { useServiceChoice } from "./account/use-service-choice.ts";
import {
  useForeground,
  useKeyboardVisible,
  useNetworkReconnect,
  usePushResponses,
  type PushInbox,
} from "./app-signals.ts";
import { useNow, type InboxVerification, type InlineQuickReply } from "./inbox/inbox-screen.tsx";
import { terminalPlace } from "./inbox/inbox-view.ts";
import { useMobileBack } from "./mobile-back.ts";
import { readMobileLink, resolveMobileLaunch } from "./mobile-launch.ts";
import {
  clearMobileNavigationEnvironment,
  clearMobileNavigationService,
  hasMobileDetail,
  initialMobileNavigation,
  mobileRootTitle,
  openTerminalDeepLink,
  resetMobileNavigationToTab,
  selectMobileTab,
  topMobileDetail,
  type MobileNavigationState,
} from "./mobile-navigation.ts";
import { PageStack } from "./page-header/page-stack.tsx";
import { mobileAccess } from "./security/access-scopes.ts";
import { DetailContent } from "./sigo-detail-content.tsx";
import { detailPageHeader, EMPTY_DETAIL_HEADER } from "./sigo-detail-pages.tsx";
import { MobileHome } from "./sigo-home.tsx";
import { useMobileNavigationActions } from "./sigo-navigation-actions.ts";
import { MobileAppShell, type MobileShellEntry } from "./sigo-shell.tsx";
import { sigoStyles as styles } from "./sigo-styles.ts";
import { InlineReplyPanel } from "./sigo-terminal-screen.tsx";
import { NoTerminalSelected } from "./split/terminal-page-header.tsx";
import { useSplitLayout } from "./split/use-split-layout.ts";
import { terminalLink } from "./terminal-link.ts";
import { openMobilePush } from "./workspaces/mobile-push.ts";
import { WorkspaceJoinOverlay } from "./workspaces/workspace-join-overlay.tsx";
import type {
  MobileJoinViewerSummary,
  MobileWorkspaceJoinTarget,
} from "./workspaces/workspace-join-state.ts";

export function MobileScreen({ launch }: { launch: ReturnType<typeof resolveMobileLaunch> }) {
  const accountCache = useQueryClient();
  const { destination } = launch;
  const { width, height } = useWindowDimensions();
  const windowLayout = useSplitLayout();
  /** Enable split layout only after sign-in: welcome, sign-in, and unreachable service screens render full-screen. */
  const [signedIn, setSignedIn] = useState(false);
  const layout = signedIn ? windowLayout : ({ split: false } as const);
  const keyboardVisible = useKeyboardVisible();
  const foreground = useForeground();
  const network = useNetworkReconnect();
  // Feed the app lifecycle and network signals to Query so it can pause and resume reads.
  useEffect(() => {
    focusManager.setFocused(foreground.active);
    onlineManager.setOnline(network.online);
  }, [foreground.active, network.online]);
  const [nav, setNav] = useState<MobileNavigationState>(() => initialMobileNavigation(destination));
  const now = useNow();
  /** Inline quick reply open in the iPad right pane. */
  const [inlineReply, setInlineReply] = useState<InlineQuickReply>();
  const [viewed, setViewed] = useState<TerminalReference>();
  /** Expanded state of the Spaces section on wide windows (iPad); collapsing stops layout polling (SIGO-195 review A9). */
  const [spacesOpen, setSpacesOpen] = useState(true);
  const [verification, setVerification] = useState<InboxVerification>();
  const [workspaceJoin, setWorkspaceJoin] = useState<MobileWorkspaceJoinTarget | undefined>(
    destination?.kind === "workspace_join"
      ? { kind: "token", token: destination.token, source: destination.source }
      : undefined,
  );
  const [workspaceJoinService, setWorkworkspaceJoinService] = useState<URL | undefined>(
    destination?.kind === "workspace_join" ? destination.service : undefined,
  );
  /** Remembered token/target while switching accounts from IOSWorkspaceJoin `otherAccount` or `signedOut`. */
  const [pendingJoinAfterSignIn, setPendingJoinAfterSignIn] = useState<{
    readonly target: MobileWorkspaceJoinTarget;
    readonly service?: URL;
  }>();
  const [activeWorkspace, setActiveWorkspace] = useState<{
    readonly id: string;
    readonly name: string;
  }>();
  const [viewerInfo, setViewerInfo] = useState<{
    readonly viewer?: MobileJoinViewerSummary;
    readonly signOut: () => Promise<void>;
  }>();
  const push = usePushResponses(foreground.active, openPush);
  const serviceChoice = useServiceChoice();
  const service = serviceChoice.service;
  const joinService = workspaceJoinService ?? service;
  /** Pairing screen: undefined when closed; code is the QR payload opened from the system camera via deep link. */
  const [pairing, setPairing] = useState<{ code?: AddDeviceCode } | undefined>(
    destination?.kind === "pair" ? { code: destination.code } : undefined,
  );
  /** Computer to open directly after QR pairing; nonce remounts "My computers" to open it. */
  const [paired, setPaired] = useState<{ computer: OpenedComputer; nonce: number }>();

  const serviceOrigin = service?.origin;
  useEffect(
    () =>
      mobileAccess.listen((scope) => {
        if (scope.origin !== serviceOrigin) return;
        if (scope.kind === "service") {
          setSignedIn(false);
          setNav(clearMobileNavigationService);
          setInlineReply(undefined);
          setVerification(undefined);
          setViewed(undefined);
          setPaired(undefined);
          setActiveWorkspace(undefined);
        } else {
          setNav((current) => clearMobileNavigationEnvironment(current, scope.environmentId));
          setInlineReply((current) =>
            current?.entry.reference.environmentId === scope.environmentId ? undefined : current,
          );
        }
      }),
    [serviceOrigin],
  );

  /** Sign in and connect: switch first if the QR belongs to another service, then sign in, verify public key, and redeem the ticket. */
  async function confirmPairing(code: AddDeviceCode) {
    const target = new URL(code.service);
    if (service?.origin !== target.origin && !serviceChoice.choose(target)) {
      throw new Error("Could not save the Service selection.");
    }
    try {
      await addThisPhone(code, AbortSignal.timeout(60_000));
    } finally {
      // The handoff can replace the Account session even if the computer rejects the ticket.
      await resetServiceAccountQueries(accountCache, target.origin);
    }
    setNav((current) => resetMobileNavigationToTab(current, "spaces"));
    setInlineReply(undefined);
    setVerification(undefined);
    setPairing(undefined);
    setPaired((current) => ({
      computer: { id: code.environmentId, name: code.computer },
      nonce: (current?.nonce ?? 0) + 1,
    }));
  }

  function dismissDetailOverlays() {
    setInlineReply(undefined);
    setVerification(undefined);
    push.dismiss();
  }

  const {
    selectTerminalFromHome,
    selectTerminalFromBot,
    selectBotFromHome,
    selectSpaceFromHome,
    selectTerminalFromSpace,
    popDetail,
    dismissDetail,
    goToInbox,
    goToSpaces,
    terminalDetails,
  } = useMobileNavigationActions({
    setNav,
    dismissOverlays: dismissDetailOverlays,
    clearInlineReply: () => setInlineReply(undefined),
  });

  function handleSignedIn(nextSignedIn: boolean) {
    setSignedIn(nextSignedIn);
    if (nextSignedIn && pendingJoinAfterSignIn) {
      setWorkspaceJoin(pendingJoinAfterSignIn.target);
      setWorkworkspaceJoinService(pendingJoinAfterSignIn.service);
      setPendingJoinAfterSignIn(undefined);
    }
  }

  function openPush(push: PushInbox) {
    openMobilePush(push, {
      service,
      accountCache,
      chooseService: serviceChoice.choose,
      goToInbox,
      dismissDetailOverlays,
      setNav,
      setWorkspaceJoinService: setWorkworkspaceJoinService,
      setWorkspaceJoin,
      setVerification,
    });
  }

  const openIncoming = useEffectEvent((input: string) => {
    const next = readMobileLink(input, service);
    if (next?.kind === "inbox") {
      goToInbox();
    } else if (next?.kind === "workspace_join") {
      if (next.service && service?.origin !== next.service.origin) {
        serviceChoice.choose(next.service);
      }
      setWorkworkspaceJoinService(next.service ?? service);
      setWorkspaceJoin({ kind: "token", token: next.token, source: next.source });
    } else if (next?.kind === "pair") {
      setPairing({ code: next.code });
    } else if (next?.kind === "terminal") {
      setNav((current) => openTerminalDeepLink(current, next.link));
      dismissDetailOverlays();
    }
  });

  useEffect(() => {
    const urls = Linking.addEventListener("url", ({ url }) => openIncoming(url));
    return () => urls.remove();
  }, []);

  const hasDetail = hasMobileDetail(nav);

  // Hardware back on phones follows the navigation stack: pairing -> pop top detail -> OS exit on root tabs.
  useMobileBack({
    enabled: !layout.split,
    pairing: pairing !== undefined,
    canPop: hasDetail,
    onClosePairing: () => setPairing(undefined),
    onPop: popDetail,
  });

  if (pairing)
    return (
      <PairScreen
        initialCode={pairing.code}
        onClose={() => setPairing(undefined)}
        onConfirm={confirmPairing}
      />
    );

  // Narrow window: Root Tabs (Inbox / Bots / Spaces) push detail screens onto the stack and unmount them on pop.
  // Wide window (iPad split): sidebar and detail pane stay visible side by side with the same navigation state.
  const top = topMobileDetail(nav);
  const topTerminal = top?.kind === "terminal" ? top : undefined;
  const topBot = top?.kind === "bot" ? top : undefined;
  const terminalVisible = topTerminal !== undefined && !(layout.split && inlineReply !== undefined);
  // In split mode, Spaces polls only when expanded; in narrow windows, only when the Spaces root tab is visible (SIGO-195 review A9).
  const spacesActive = spacesPollingActive({
    foreground: foreground.active,
    split: layout.split,
    spacesOpen,
    tab: nav.tab,
    showHome: !hasDetail,
  });

  const home = (
    <MobileHome
      service={service}
      split={layout.split}
      foregroundActive={foreground.active}
      currentEnvironmentId={
        topTerminal?.link.reference.environmentId ??
        topBot?.ref.environmentId ??
        (top?.kind === "space" ? top.target.environmentId : undefined)
      }
      spacesActive={spacesActive}
      spacesOpen={spacesOpen}
      networkEpoch={network.reconnectEpoch}
      tab={nav.tab}
      terminalVisible={terminalVisible}
      topTerminal={topTerminal}
      topBot={topBot}
      viewed={viewed}
      inlineReplyEnabled={layout.split}
      verification={verification}
      pairedComputer={paired?.computer}
      pairedNonce={paired?.nonce ?? 0}
      activeContainer={activeWorkspace}
      onTab={(nextTab) => setNav((current) => selectMobileTab(current, nextTab))}
      onSpacesOpen={setSpacesOpen}
      onInlineReply={setInlineReply}
      onScan={() => setPairing({})}
      onChangeService={serviceChoice.choose}
      onSignedIn={handleSignedIn}
      onViewerChange={setViewerInfo}
      onContainerJoined={(container) =>
        setActiveWorkspace({ id: container.id, name: container.name })
      }
      onOpenContainerJoin={(nextTarget) => {
        setWorkworkspaceJoinService(service);
        setWorkspaceJoin(nextTarget);
      }}
      onContainerRemoved={(containerName) => {
        setActiveWorkspace(undefined);
        setWorkworkspaceJoinService(service);
        setWorkspaceJoin({ kind: "removed", workspaceName: containerName });
      }}
      onOpenBot={selectBotFromHome}
      onOpenSpace={selectSpaceFromHome}
      onOpenTerminal={(reference, viaInbox, title, place) =>
        selectTerminalFromHome(
          terminalLink(service!, reference.environmentId, reference),
          viaInbox,
          title,
          place,
        )
      }
    />
  );

  const detailEntries = nav.stack.map((entry, index) => ({
    key: entry.key,
    header: detailPageHeader(entry),
    isTop: index === nav.stack.length - 1,
  }));

  function renderEntry(shellEntry: MobileShellEntry, isTop: boolean, entryVisible: boolean) {
    const entry = nav.stack.find((candidate) => candidate.key === shellEntry.key);
    if (!entry) return null;
    return (
      <DetailContent
        entry={entry}
        isTop={isTop}
        entryVisible={entryVisible}
        service={service}
        split={layout.split}
        foregroundActive={foreground.active}
        pushPending={push.pending}
        networkEpoch={network.reconnectEpoch}
        now={now}
        resume={foreground.resume}
        headerHidden={!layout.split && width > height && keyboardVisible}
        onPopDetail={popDetail}
        onGoToInbox={goToInbox}
        onGoToSpaces={goToSpaces}
        terminalDetails={terminalDetails}
        onOpenBotTerminal={(reference, title) =>
          selectTerminalFromBot(terminalLink(service!, reference.environmentId, reference), title)
        }
        onOpenSpaceTerminal={(reference, title, place) =>
          selectTerminalFromSpace(
            terminalLink(service!, reference.environmentId, reference),
            title,
            place,
          )
        }
        onViewing={setViewed}
      />
    );
  }

  const workspaceJoinOverlay = joinService ? (
    <WorkspaceJoinOverlay
      service={joinService}
      target={workspaceJoin}
      viewer={viewerInfo?.viewer}
      onClose={() => setWorkspaceJoin(undefined)}
      onJoined={(workspace) => setActiveWorkspace({ id: workspace.id, name: workspace.name })}
      onUseAnotherAccount={async () => {
        if (workspaceJoin) {
          setPendingJoinAfterSignIn({
            target: workspaceJoin,
            ...(workspaceJoinService !== undefined && { service: workspaceJoinService }),
          });
        }
        setWorkspaceJoin(undefined);
        await viewerInfo?.signOut();
      }}
      onGoToInbox={goToInbox}
      onRequestSignIn={() => {
        if (workspaceJoin) {
          setPendingJoinAfterSignIn({
            target: workspaceJoin,
            ...(workspaceJoinService !== undefined && { service: workspaceJoinService }),
          });
        }
        setWorkspaceJoin(undefined);
      }}
    />
  ) : null;

  const inlineReplyPane =
    inlineReply && service ? (
      // The inline reply has no column bar, so it pads the status bar itself.
      <SafeAreaView style={styles.screen} edges={["top"]}>
        <InlineReplyPanel
          service={service}
          reply={inlineReply}
          onClose={() => setInlineReply(undefined)}
          onOpenTerminal={() =>
            selectTerminalFromHome(
              terminalLink(
                service,
                inlineReply.entry.reference.environmentId,
                inlineReply.entry.reference,
              ),
              true,
              inlineReply.entry.title,
              terminalPlace(inlineReply.entry, inlineReply.computerName),
            )
          }
        />
      </SafeAreaView>
    ) : undefined;

  return (
    <MobileAppShell
      layout={layout}
      pushFailed={push.failed}
      signedIn={signedIn}
      home={home}
      joinOverlay={workspaceJoinOverlay}
      rootTitle={mobileRootTitle(nav.tab)}
      onDismiss={dismissDetail}
      entries={detailEntries}
      renderEntry={renderEntry}
      inlineReply={inlineReplyPane}
      hasInlineReply={inlineReply !== undefined}
      emptyDetail={
        hasDetail ? null : (
          <PageStack screenId="detail-empty" header={EMPTY_DETAIL_HEADER}>
            <NoTerminalSelected />
          </PageStack>
        )
      }
    />
  );
}

export { Sigo } from "./sigo-startup.tsx";
