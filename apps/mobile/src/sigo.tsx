import type { TerminalReference } from "@sigo/terminals/contract";
import { focusManager, onlineManager, useQueryClient } from "@tanstack/react-query";
import { useEffect, useEffectEvent, useState } from "react";
import { Alert, Linking, Modal, useWindowDimensions } from "react-native";

import { accountApi } from "./account/account-api.ts";
import { PairScreen } from "./account/pair-screen.tsx";
import { parkedOwner } from "./account/parked-accounts.ts";
import { useSwitchAccount } from "./account/switch-account.ts";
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
import { showComputer } from "./inbox/terminals-space-store.ts";
import type { InboxVerification } from "./inbox/use-inbox-verification.ts";
import { useNow } from "./inbox/use-now.ts";
import { LendingHost } from "./lending/lending-host.tsx";
import { useMobileBack } from "./mobile-back.ts";
import { readMobileLink, resolveMobileLaunch } from "./mobile-launch.ts";
import {
  clearMobileNavigationEnvironment,
  openBotFromPush,
  openMobileExplainer,
  clearMobileNavigationService,
  initialMobileNavigation,
  isBotPage,
  mobileRootTitle,
  openTerminalDeepLink,
  resetMobileNavigationToTab,
  selectMobileTab,
  topMobileDetail,
  type MobileNavigationState,
} from "./mobile-navigation.ts";
import { mobileAccess } from "./security/access-scopes.ts";
import { DetailContent } from "./sigo-detail-content.tsx";
import { detailEnvironmentId, detailPageHeader } from "./sigo-detail-pages.tsx";
import { MobileHome } from "./sigo-home.tsx";
import { useMobileNavigationActions } from "./sigo-navigation-actions.ts";
import { MobileAppShell, type MobileShellEntry } from "./sigo-shell.tsx";
import { useOpenFirstWaiting } from "./split/first-waiting.ts";
import { useSplitLayout } from "./split/use-split-layout.ts";
import { terminalLink, type TerminalPlace } from "./terminal-link.ts";
import { openMobilePush, useTaskPush } from "./workspaces/mobile-push.ts";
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
  const [viewed, setViewed] = useState<TerminalReference>();
  const [verification, setVerification] = useState<InboxVerification>();
  const [activeWorkspace, setActiveWorkspace] = useState<Readonly<{ id: string; name: string }>>();
  const [viewerInfo, setViewerInfo] = useState<{
    readonly viewer?: MobileJoinViewerSummary;
    readonly signOut: () => Promise<void>;
  }>();
  const { switchTo } = useSwitchAccount();
  const push = usePushResponses(foreground.active, openPush);
  const { service, choose } = useServiceChoice();
  const task = useTaskPush(service, foreground.active, signedIn);
  const join = useWorkspaceJoin(destination, { service, choose });
  /** Counts the pairings: each one starts the home again. */
  const [paired, setPaired] = useState(0);
  const pairing = usePhonePairing(
    destination?.kind === "pair" ? destination.code : undefined,
    { service, choose },
    (computer, switched) => {
      if (switched) {
        task.openTask(undefined);
        setActiveWorkspace(undefined);
        join.reset();
        setViewerInfo(undefined);
      }
      setNav((current) => resetMobileNavigationToTab(current, "inbox"));
      setVerification(undefined);
      showComputer(computer.id);
      setPaired((count) => count + 1);
    },
  );

  const serviceOrigin = service?.origin;
  const [pendingDecision, setPendingDecision] = useState(
    destination?.kind === "decision" ? destination : undefined,
  );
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
          setVerification(undefined);
          setViewed(undefined);
          setActiveWorkspace(undefined);
        } else {
          setNav((current) => clearMobileNavigationEnvironment(current, scope.environmentId));
        }
      }),
    [serviceOrigin],
  );

  function dismissDetailOverlays() {
    setVerification(undefined);
    push.dismiss();
  }

  const {
    selectTerminalFromHome,
    selectTerminalFromBot,
    selectBotFromHome,
    selectBotFromBot,
    botPages,
    selectChangesFromHome,
    popDetail,
    dismissDetail,
    goToInbox,
    terminalDetails,
  } = useMobileNavigationActions({ setNav, dismissOverlays: dismissDetailOverlays });

  function openTerminal(reference: TerminalReference, title?: string, place?: TerminalPlace) {
    if (service) selectTerminalFromHome(terminalLink(service, reference), title, place);
  }

  function handleSignedIn(nextSignedIn: boolean) {
    setSignedIn(nextSignedIn);
    if (nextSignedIn) join.resumeAfterSignIn();
  }

  async function openPush(push: PushInbox) {
    // Mentions reach the account in use only (decision 0243).
    if (task.open(push, service, choose)) return;
    const computer = push.bot?.environmentId ?? push.environmentId;
    // It can belong to an account that is not in use now (decision 0243).
    const owner =
      computer === undefined
        ? undefined
        : await parkedOwner(push.service, computer).catch(() => undefined);
    if (owner) {
      try {
        await switchTo({ service: push.service, next: owner });
        task.openTask(undefined);
      } catch {
        Alert.alert(`Could not switch to ${owner.name}`, "Choose the account in Settings.");
        return;
      }
    }
    openMobilePush(push, {
      service,
      accountCache,
      chooseService: choose,
      goToInbox,
      dismissDetailOverlays,
      setNav,
      openWorkspaceJoin: join.open,
      setVerification,
    });
  }

  useEffect(() => {
    if (destination?.kind === "computer") showComputer(destination.environmentId);
  }, [destination]);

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
    } else if (next?.kind === "computer") {
      goToInbox();
      showComputer(next.environmentId);
    } else if (next?.kind === "terminal") {
      setNav((current) => openTerminalDeepLink(current, next.link));
      dismissDetailOverlays();
    }
  });

  useEffect(() => {
    const urls = Linking.addEventListener("url", ({ url }) => openIncoming(url));
    return () => urls.remove();
  }, []);

  const hasDetail = nav.stack.length > 0;

  // Hardware back follows the navigation stack: pairing -> pop top detail -> OS exit. Beside the list the first page
  // has no Back, so there it stays.
  useMobileBack({
    enabled: true,
    pairing: pairing.pending !== undefined,
    canPop: layout.split ? nav.stack.length > 1 : hasDetail,
    onClosePairing: pairing.close,
    onPop: popDetail,
  });

  useOpenFirstWaiting(layout.split, hasDetail, ({ reference, title }) =>
    openTerminal(reference, title),
  );

  // A narrow window pushes what is open over the tabs; a wide one shows it beside the list, from the same state.
  const top = topMobileDetail(nav);
  const topTerminal = top?.kind === "terminal" ? top : undefined;
  const terminalVisible = topTerminal !== undefined;

  const home = (
    <MobileHome
      service={service}
      split={layout.split}
      foregroundActive={foreground.active}
      currentEnvironmentId={detailEnvironmentId(top)}
      inboxActive={foreground.active && (layout.split || (nav.tab === "inbox" && !hasDetail))}
      networkEpoch={network.reconnectEpoch}
      tab={nav.tab}
      terminalVisible={terminalVisible}
      topTerminal={topTerminal}
      topBot={isBotPage(top) ? top : undefined}
      viewed={viewed}
      verification={verification}
      pairedNonce={paired}
      activeContainer={activeWorkspace}
      onTab={(nextTab) => setNav((current) => selectMobileTab(current, nextTab))}
      onScan={() => pairing.show()}
      onChangeService={choose}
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
      onOpenTask={task.openTask}
      onOpenBot={selectBotFromHome}
      onOpenChanges={(reference, title) =>
        selectChangesFromHome(terminalLink(service!, reference), title)
      }
      onOpenTerminal={openTerminal}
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
        overTerminal={nav.stack.at(-2)?.kind === "terminal"}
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
        terminalDetails={terminalDetails}
        botPages={botPages}
        onOpenBot={(botId, environmentId) => selectBotFromBot({ botId, environmentId })}
        onNext={(next) =>
          "bot" in next
            ? selectBotFromHome(next.bot)
            : openTerminal(next.agent.reference, next.agent.title)
        }
        onOpenBotTerminal={(reference, title) =>
          selectTerminalFromBot(terminalLink(service!, reference), title)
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
      onLarkSignIn={(next) => switchTo({ service: join.service!, next })}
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
      {task.page()}
      <LendingHost
        service={signedIn ? service : undefined}
        places={{
          openTerminal,
          newBot: () => setNav((current) => resetMobileNavigationToTab(current, "bots")),
          newTerminal: goToInbox,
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
          current={topTerminal?.link.reference}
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
