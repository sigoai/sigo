import type { TerminalReference } from "@sigo/terminals/contract";
import { focusManager, onlineManager, useQueryClient } from "@tanstack/react-query";
import { useEffect, useEffectEvent, useState } from "react";
import { Linking, Modal, useWindowDimensions } from "react-native";

import { accountApi } from "./account/account-api.ts";
import type { OpenedComputer } from "./account/account-home.tsx";
import { PairScreen } from "./account/pair-screen.tsx";
import { spacesPollingActive } from "./account/spaces-activity.ts";
import { usePhonePairing } from "./account/use-phone-pairing.ts";
import { useServiceChoice } from "./account/use-service-choice.ts";
import {
  useForeground,
  useKeyboardVisible,
  useNetworkReconnect,
  usePushResponses,
  type PushInbox,
} from "./app-signals.ts";
import { useLostSignIn } from "./bots/connectors/lost-sign-in.ts";
import { MobileExplainerContext } from "./explainers/explainer-context.ts";
import type { InboxVerification, InlineQuickReply } from "./inbox/inbox-screen.tsx";
import { useNow } from "./inbox/use-now.ts";
import { LendingHost } from "./lending/lending-host.tsx";
import { useMobileBack } from "./mobile-back.ts";
import { readMobileLink, resolveMobileLaunch, type MobileDestination } from "./mobile-launch.ts";
import {
  clearMobileNavigationEnvironment,
  openBotFromPush,
  openMobileExplainer,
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
import { detailPageHeader, EMPTY_DETAIL_HEADER, MobileInlineReply } from "./sigo-detail-pages.tsx";
import { MobileHome } from "./sigo-home.tsx";
import { useMobileNavigationActions } from "./sigo-navigation-actions.ts";
import { MobileAppShell, type MobileShellEntry } from "./sigo-shell.tsx";
import { NoTerminalSelected } from "./split/terminal-page-header.tsx";
import { useSplitLayout } from "./split/use-split-layout.ts";
import { terminalLink } from "./terminal-link.ts";
import { openMobilePush } from "./workspaces/mobile-push.ts";
import { useWorkspaceJoin } from "./workspaces/use-workspace-join.ts";
import { WorkspaceJoinOverlay } from "./workspaces/workspace-join-overlay.tsx";
import type { MobileJoinViewerSummary } from "./workspaces/workspace-join-state.ts";

export function MobileScreen({ launch }: { launch: ReturnType<typeof resolveMobileLaunch> }) {
  const accountCache = useQueryClient();
  const { destination } = launch;
  useLostSignIn(destination);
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
  const join = useWorkspaceJoin(destination, serviceChoice);
  const [paired, setPaired] = useState<{ computer: OpenedComputer; nonce: number }>();
  const pairing = usePhonePairing(
    destination?.kind === "pair" ? destination.code : undefined,
    serviceChoice,
    (computer, switched) => {
      if (switched) {
        setActiveWorkspace(undefined);
        join.reset();
        setViewerInfo(undefined);
      }
      setNav((current) => resetMobileNavigationToTab(current, "spaces"));
      setInlineReply(undefined);
      setVerification(undefined);
      setPaired((current) => ({ computer, nonce: (current?.nonce ?? 0) + 1 }));
    },
  );

  const serviceOrigin = service?.origin;
  const [pendingDecision, setPendingDecision] = useState<
    Extract<MobileDestination, { kind: "decision" }> | undefined
  >(destination?.kind === "decision" ? destination : undefined);
  useEffect(() => {
    if (!signedIn || !serviceOrigin || !pendingDecision) return;
    const controller = new AbortController();
    // A link cannot select a Service. Check its origin against the signed-in Service's discovery.
    void accountApi(new URL(serviceOrigin))
      .probe(controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return;
        setPendingDecision(undefined);
        if (!result.ok || result.metadata.web?.replace(/\/$/, "") !== pendingDecision.origin)
          return;
        setNav((current) => openBotFromPush(current, pendingDecision));
        setInlineReply(undefined);
        setVerification(undefined);
      })
      .catch(() => {
        // The probe only rejects on cancellation or a failed network read.
        if (!controller.signal.aborted) setPendingDecision(undefined);
      });
    return () => controller.abort();
  }, [signedIn, serviceOrigin, pendingDecision]);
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

  function dismissDetailOverlays() {
    setInlineReply(undefined);
    setVerification(undefined);
    push.dismiss();
  }

  const {
    selectTerminalFromHome,
    selectTerminalFromBot,
    selectBotFromHome,
    selectBotFromBot,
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
    if (nextSignedIn) join.resumeAfterSignIn();
  }

  function openPush(push: PushInbox) {
    openMobilePush(push, {
      service,
      accountCache,
      chooseService: serviceChoice.choose,
      goToInbox,
      dismissDetailOverlays,
      setNav,
      openWorkspaceJoin: join.open,
      setVerification,
    });
  }

  const openIncoming = useEffectEvent((input: string) => {
    const next = readMobileLink(input, service);
    if (next?.kind === "decision") {
      setPendingDecision(next);
    } else if (next?.kind === "inbox") {
      goToInbox();
    } else if (next?.kind === "workspace_join") {
      join.openLink(next);
    } else if (next?.kind === "pair") {
      pairing.show(next.code);
    } else if (next?.kind === "explainer") {
      setNav((current) => openMobileExplainer(current, next.target));
      dismissDetailOverlays();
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
    pairing: pairing.pending !== undefined,
    canPop: hasDetail,
    onClosePairing: pairing.close,
    onPop: popDetail,
  });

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
      inboxActive={foreground.active && (layout.split || (nav.tab === "inbox" && !hasDetail))}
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
      onScan={() => pairing.show()}
      onChangeService={serviceChoice.choose}
      onSignedIn={handleSignedIn}
      onViewerChange={setViewerInfo}
      onContainerJoined={(container) =>
        setActiveWorkspace({ id: container.id, name: container.name })
      }
      onOpenContainerJoin={(nextTarget) => join.open(nextTarget)}
      onContainerRemoved={(containerName) => {
        setActiveWorkspace(undefined);
        join.open({ kind: "removed", workspaceName: containerName });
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
        onOpenBot={(botId, environmentId) => selectBotFromBot({ botId, environmentId })}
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

  const workspaceJoinOverlay = join.service ? (
    <WorkspaceJoinOverlay
      service={join.service}
      target={join.target}
      viewer={viewerInfo?.viewer}
      onClose={join.close}
      onJoined={(workspace) => setActiveWorkspace({ id: workspace.id, name: workspace.name })}
      onUseAnotherAccount={async () => {
        // The sheet stays open until the account is signed out, so it can say when that failed.
        await viewerInfo?.signOut();
        join.rememberForSignIn();
      }}
      onGoToInbox={goToInbox}
      onRequestSignIn={join.requestSignIn}
    />
  ) : null;

  return (
    <MobileExplainerContext
      value={
        signedIn && service
          ? {
              service,
              open: (target) => setNav((current) => openMobileExplainer(current, target)),
            }
          : undefined
      }
    >
      <LendingHost
        service={signedIn ? service : undefined}
        places={{
          openTerminal: (reference, title) =>
            service &&
            selectTerminalFromHome(
              terminalLink(service, reference.environmentId, reference),
              false,
              title,
            ),
          newBot: () => setNav((current) => resetMobileNavigationToTab(current, "bots")),
          newTerminal: goToSpaces,
        }}
      >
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
          inlineReply={
            inlineReply && service ? (
              <MobileInlineReply
                service={service}
                reply={inlineReply}
                onClose={() => setInlineReply(undefined)}
                onOpenTerminal={selectTerminalFromHome}
              />
            ) : undefined
          }
          hasInlineReply={inlineReply !== undefined}
          emptyDetail={
            hasDetail ? null : (
              <PageStack screenId="detail-empty" header={EMPTY_DETAIL_HEADER}>
                <NoTerminalSelected />
              </PageStack>
            )
          }
        />
      </LendingHost>
      {pairing.pending && (
        <Modal visible onRequestClose={pairing.close}>
          <PairScreen
            key={pairing.pending.key}
            initialCode={pairing.pending.code}
            onClose={pairing.close}
            onConfirm={pairing.confirm}
            committed={pairing.committed}
          />
        </Modal>
      )}
    </MobileExplainerContext>
  );
}

export { Sigo } from "./sigo-startup.tsx";
