import type { AddDeviceCode } from "@sigo/access/contract";
import { resetServiceAccountQueries } from "@sigo/accounts/headless";
import { createSigoQueryClient, useStore } from "@sigo/state/react";
import {
  sameTerminalReference,
  shownTitle,
  type TerminalReference,
} from "@sigo/terminals/contract";
import { workspacesQueryKeys } from "@sigo/workspaces/headless";
import {
  focusManager,
  onlineManager,
  QueryClientProvider,
  useQueryClient,
} from "@tanstack/react-query";
import { getLastNotificationResponse } from "expo-notifications";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { Linking, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { KeyboardProvider } from "react-native-keyboard-controller";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { ScreenStack, ScreenStackItem } from "react-native-screens";

import { AccountHome, type OpenedComputer } from "./account/account-home.tsx";
import { addThisPhone } from "./account/add-device.ts";
import { ComputerUpdateCallout, refusalMessages } from "./account/computer-screen.tsx";
import { PairScreen } from "./account/pair-screen.tsx";
import { loadServiceChoice } from "./account/service-choice.ts";
import { ServiceForm } from "./account/service-switch.tsx";
import { SpaceDetailScreen } from "./account/space-detail-screen.tsx";
import { spaceDetailPageHeader } from "./account/space-detail.tsx";
import type { OpenedSpaceTarget } from "./account/space-list.tsx";
import { spacesPollingActive } from "./account/spaces-activity.ts";
import { useServiceChoice } from "./account/use-service-choice.ts";
import {
  AppSignalsContext,
  createAppSignals,
  useForeground,
  useKeyboardVisible,
  useNetworkReconnect,
  usePushResponses,
  type PushInbox,
} from "./app-signals.ts";
import { BotChatScreen } from "./bots/bot-chat-screen.tsx";
import type { SelectedBotRef } from "./bots/bots-list-screen.tsx";
import type { EnvironmentConnection } from "./environment/connection.ts";
import { useEnvironmentProjection } from "./environment/environment-projection.ts";
import { AccessRefused, type AccessRefusal } from "./environment/join.ts";
import {
  prewarmMobileNotification,
  reconnectMobileEnvironment,
  relayConnectionFor,
} from "./environment/relay.ts";
import { accountInboxesStore } from "./inbox/account-inboxes-store.ts";
import { useNow, type InboxVerification, type InlineQuickReply } from "./inbox/inbox-screen.tsx";
import { folderName, terminalPlace } from "./inbox/inbox-view.ts";
import { QuickReply } from "./inbox/quick-reply.tsx";
import { useMobileBack } from "./mobile-back.ts";
import { readMobileLink, resolveMobileLaunch } from "./mobile-launch.ts";
import {
  clearMobileNavigationEnvironment,
  clearMobileNavigationService,
  dismissMobileDetail,
  hasMobileDetail,
  initialMobileNavigation,
  mobileRootTitle,
  openBotFromHome,
  openBotFromPush,
  openSpaceFromHome,
  openTerminalDeepLink,
  openTerminalFromBot,
  openTerminalFromHome,
  openTerminalFromSpace,
  popMobileNavigation,
  resetMobileNavigationToTab,
  selectMobileTab,
  topMobileDetail,
  type MobileDetailEntry,
  type MobileNavigationState,
} from "./mobile-navigation.ts";
import { MobileScreenStack, type MobileStackEntry } from "./mobile-stack.tsx";
import { hiddenHeaderConfig } from "./page-header/native-header-config.tsx";
import { PageHeaderDeclaration } from "./page-header/page-header-slot.tsx";
import type { PageHeader } from "./page-header/page-header.ts";
import { PageStack } from "./page-header/page-stack.tsx";
import { ScreenModalHostProvider, ScreenModalOutlet } from "./page-header/screen-modal.tsx";
import { useAppFonts } from "./platform/theme/fonts.ts";
import { ThemeProvider } from "./platform/theme/ThemeProvider.tsx";
import {
  bindMobileAccessQueries,
  clearMobileEnvironment,
  mobileAccess,
  restoreMobileAccessFences,
} from "./security/access-scopes.ts";
import { SplitShell } from "./split/split-shell.tsx";
import {
  NoTerminalSelected,
  terminalPageHeader,
  type TerminalView,
} from "./split/terminal-page-header.tsx";
import { useSplitLayout } from "./split/use-split-layout.ts";
import {
  chooseTerminalView,
  migrateMobilePreferences,
  terminalViewKey,
  terminalViewsStore,
} from "./storage/preferences-storage.ts";
import { hasChatSource, TerminalChat } from "./terminal-chat.tsx";
import type { TerminalClipboardOperation } from "./terminal-clipboard-operation.ts";
import { terminalDraftTargetFromLink } from "./terminal-drafts.ts";
import {
  terminalLink,
  terminalPlaceSubtitle,
  type TerminalLink,
  type TerminalPlace,
} from "./terminal-link.ts";
import { TerminalObserver } from "./terminal-observer.tsx";
import { forgetClosedPanes, livePaneSignature } from "./terminal-pane-input.ts";
import { Button, Callout, Card, FormScrollView } from "./ui/index.ts";
import { ShellKeyboardAvoidingView } from "./ui/infra/keyboard/ShellKeyboardAvoidingView.tsx";
import { SheetPresenceProvider } from "./ui/infra/sheet-presence/SheetPresenceProvider.tsx";
import { WorkspaceJoinSheet } from "./workspaces/workspace-join-sheet.tsx";
import type {
  MobileJoinViewerSummary,
  MobileWorkspaceJoinTarget,
} from "./workspaces/workspace-join-state.ts";

function TerminalScreen({
  link,
  title,
  place,
  active,
  resume,
  networkEpoch,
  fromInbox,
  tablet,
  headerHidden,
  visible,
  onInbox,
  onSpaces,
  onViewing,
  keyboardInput,
}: {
  link: TerminalLink;
  title: string;
  place: TerminalPlace | undefined;
  active: boolean;
  resume: number;
  networkEpoch: number;
  fromInbox: boolean;
  /** iPad split layout (no phone key bar or Spaces jump; the detail column bar has no back button). */
  tablet: boolean;
  /** Hide the phone bar in landscape when the keyboard is shown. */
  headerHidden: boolean;
  visible: boolean;
  /** Chat view RequestCard "N more" jump: clears the detail stack and switches to Inbox. */
  onInbox: () => void;
  /** Disconnected / identity-mismatch banner recovery action: clears the detail stack and switches to Spaces. */
  onSpaces: () => void;
  onViewing: (viewing: boolean) => void;
  /** iPad split layout: terminal view receives hardware keyboard directly; first keypress triggers implicit take control. */
  keyboardInput: boolean;
}) {
  const [attempt, setAttempt] = useState(0);
  const [refusal, setRefusal] = useState<AccessRefusal>();
  const [replyUnconfirmed, setReplyUnconfirmed] = useState(false);
  const [reauthorized, setReauthorized] = useState<EnvironmentConnection>();
  const environment = reauthorized ?? relayConnectionFor(link.service, link.environmentId);
  const draftTarget = terminalDraftTargetFromLink(link);
  // Remembered per terminal on this phone; Chat until a view is chosen.
  const chosenView =
    useStore(terminalViewsStore, (views) => views[terminalViewKey(link.reference)]) ?? "chat";
  const projection = useEnvironmentProjection(
    environment,
    active && !refusal,
    networkEpoch,
    link.reference,
  );
  // Terminal screen mounts per link; paste operations and notices stay on the screen, preserving feedback across disconnects and background switches.
  const latestPaste = useRef<TerminalClipboardOperation | undefined>(undefined);
  const folder = folderName(projection.terminal?.cwd ?? null);
  const [pasteNotice, setPasteNotice] = useState("");
  const accessSignal = environment.access?.signal;
  // Drafts are cleared synchronously by `mobileAccess` via `terminalDrafts.bindAccess`; reset local screen UI state here.
  const resetTransientState = useEffectEvent(() => {
    setReplyUnconfirmed(false);
    setPasteNotice("");
    latestPaste.current = undefined;
  });
  useEffect(() => {
    accessSignal?.addEventListener("abort", resetTransientState, { once: true });
    return () => accessSignal?.removeEventListener("abort", resetTransientState);
  }, [accessSignal]);
  // A pane that a fresh directory no longer lists has closed: drop its stored draft and send history (SIGO-716).
  const directory =
    projection.state.phase === "ready" ? projection.state.projection?.directory : undefined;
  const livePanes = livePaneSignature(directory);
  const forgetClosed = useEffectEvent(() => {
    if (!directory) return;
    forgetClosedPanes(
      { origin: draftTarget.serviceOrigin, environmentId: draftTarget.environmentId },
      directory,
    );
  });
  useEffect(() => {
    if (livePanes !== "") forgetClosed();
  }, [livePanes]);

  async function reconnectRefused() {
    try {
      setReauthorized(await reconnectMobileEnvironment(link.service, link.environmentId));
      setRefusal(undefined);
      setAttempt((current) => current + 1);
    } catch (error) {
      if (error instanceof AccessRefused) setRefusal(error.reason);
    }
  }

  const accessRefusal = refusal ?? projection.state.refusal;
  if (accessRefusal) {
    const subtitle = terminalPlaceSubtitle(place, link.reference.address, link.reference.coreId);
    return (
      <View style={styles.screen}>
        <PageHeaderDeclaration header={terminalPageHeader({ title, subtitle })} />
        <FormScrollView contentContainerClassName="p-4 gap-3">
          <Callout tone="destructive" alert testID="terminal-refused">
            {refusalMessages[accessRefusal]}
          </Callout>
          {pasteNotice && (
            <Callout tone="warning" alert testID="terminal-paste-notice">
              {pasteNotice}
            </Callout>
          )}
          <Button variant="ghost" onPress={() => void reconnectRefused()}>
            Reconnect
          </Button>
        </FormScrollView>
      </View>
    );
  }

  if (projection.state.updateAction) {
    const subtitle = terminalPlaceSubtitle(place, link.reference.address, link.reference.coreId);
    return (
      <View style={styles.screen}>
        <PageHeaderDeclaration header={terminalPageHeader({ title, subtitle })} />
        <FormScrollView contentContainerClassName="p-4 gap-3">
          <ComputerUpdateCallout
            action={projection.state.updateAction}
            testID="terminal-update-required"
          />
        </FormScrollView>
      </View>
    );
  }

  // An agent terminal with Chat opens in Chat (decision 0034); the title switches views (decision 0095). Without a Chat
  // source (another program, or the agent exited) the terminal view shows.
  const chatAvailable =
    projection.terminal?.state === "live" &&
    hasChatSource(projection.terminal.program, projection.terminal.chatHook === true);
  const view: TerminalView = chatAvailable ? chosenView : "terminal";
  const viewSwitch = chatAvailable
    ? {
        current: view,
        onSelect: (next: TerminalView) => chooseTerminalView(link.reference, next),
      }
    : undefined;
  const viewTitle =
    projection.terminal?.name || shownTitle(projection.terminal?.title ?? "") || title;
  const shownPlace = folder ? { ...place, folder } : place;
  const subtitle = terminalPlaceSubtitle(shownPlace, link.reference.address, link.reference.coreId);
  // Native bar described here and published by the view (the observer adds `More`), on the phone stack and in the
  // iPad split detail column alike.
  const pageHeader = terminalPageHeader({
    title: viewTitle,
    subtitle,
    view: viewSwitch,
    hidden: headerHidden,
  });
  if (view === "chat")
    return (
      <TerminalChat
        environment={environment}
        reference={link.reference}
        draftTarget={draftTarget}
        cwd={projection.terminal?.cwd}
        active={active}
        onTerminal={() => chooseTerminalView(link.reference, "terminal")}
        onInbox={onInbox}
        onViewing={onViewing}
        pageHeader={pageHeader}
      />
    );

  return (
    <TerminalObserver
      // Keep key and mount across backgrounding and reconnects: preserve the last native terminal frame until the new generation's first frame is ready.
      active={active}
      link={link}
      environment={environment}
      environmentState={projection.state}
      place={shownPlace}
      hint={fromInbox ? "Check the request in the terminal before sending a reply." : undefined}
      replyUnconfirmed={replyUnconfirmed}
      setReplyUnconfirmed={setReplyUnconfirmed}
      clipboardFeedback={{
        pasteNotice,
        setPasteNotice,
        isCurrentPaste: (paste) => latestPaste.current === paste,
        rememberPaste: (paste) => {
          latestPaste.current = paste;
        },
      }}
      pageHeader={pageHeader}
      onSpaces={onSpaces}
      onViewing={onViewing}
      tablet={tablet}
      headerHidden={headerHidden}
      visible={visible}
      // Computers sign in via account delegation; show the reason when refused.
      onAccessRequired={(reason = "grant_rejected") => {
        if (environment.access)
          void clearMobileEnvironment(environment.access, new AccessRefused(reason));
        setRefusal(reason);
      }}
      onRetry={() => {
        projection.reconnectNow();
        setAttempt((current) => current + 1);
      }}
      reconnectToken={attempt + resume + networkEpoch}
      keyboardInput={keyboardInput}
    />
  );
}

/** Inline quick reply inside the iPad split right pane (long-pressing Inbox in wide windows does not open a modal sheet). */
function InlineReplyPanel({
  service,
  reply,
  onClose,
  onOpenTerminal,
}: {
  service: URL;
  reply: InlineQuickReply;
  onClose: () => void;
  onOpenTerminal: () => void;
}) {
  const now = useNow();
  return (
    <QuickReply
      key={JSON.stringify(reply.request)}
      inline
      service={service}
      feed={reply.feed}
      entry={reply.entry}
      request={reply.request}
      computerName={reply.computerName}
      now={now}
      onClose={onClose}
      onOpenTerminal={onOpenTerminal}
      onMark={reply.onMark}
      onShowInSpaces={() => {
        onClose();
        reply.onShowInSpaces();
      }}
    />
  );
}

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

  function selectTerminalFromHome(
    next: TerminalLink,
    viaInbox = false,
    title?: string,
    place?: TerminalPlace,
  ) {
    setNav((current) =>
      openTerminalFromHome(current, {
        link: next,
        fromInbox: viaInbox,
        originTab: viaInbox ? "inbox" : "spaces",
        title,
        place,
      }),
    );
    dismissDetailOverlays();
  }

  function selectTerminalFromBot(next: TerminalLink, title?: string, place?: TerminalPlace) {
    setNav((current) => openTerminalFromBot(current, { link: next, title, place }));
    dismissDetailOverlays();
  }

  function selectBotFromHome(ref: SelectedBotRef, environmentName: string, online: boolean) {
    setNav((current) => openBotFromHome(current, { ref, environmentName, online }));
    dismissDetailOverlays();
  }

  function selectSpaceFromHome(target: OpenedSpaceTarget) {
    setNav((current) => openSpaceFromHome(current, target));
    dismissDetailOverlays();
  }

  function selectTerminalFromSpace(next: TerminalLink, title?: string, place?: TerminalPlace) {
    setNav((current) => openTerminalFromSpace(current, { link: next, title, place }));
    dismissDetailOverlays();
  }

  function popDetail() {
    setNav(popMobileNavigation);
  }

  function dismissDetail(key: string) {
    setNav((current) => dismissMobileDetail(current, key));
  }

  function goToInbox() {
    setNav((current) => resetMobileNavigationToTab(current, "inbox"));
    setInlineReply(undefined);
  }

  function goToSpaces() {
    setNav((current) => resetMobileNavigationToTab(current, "spaces"));
    setInlineReply(undefined);
  }

  function handleSignedIn(nextSignedIn: boolean) {
    setSignedIn(nextSignedIn);
    if (nextSignedIn && pendingJoinAfterSignIn) {
      setWorkspaceJoin(pendingJoinAfterSignIn.target);
      setWorkworkspaceJoinService(pendingJoinAfterSignIn.service);
      setPendingJoinAfterSignIn(undefined);
    }
  }

  /** Tap notification: switch to the push's service, open Workspace join sheet/Inbox, Bot conversation, or terminal verification. */
  function openPush({
    service: pushService,
    environmentId,
    target,
    reply,
    bot,
    workspace,
  }: PushInbox) {
    if (service?.origin !== pushService.origin && !serviceChoice.choose(pushService)) return;
    if (workspace) {
      if (workspace.kind === "workspace_invitation") {
        setWorkworkspaceJoinService(pushService);
        setWorkspaceJoin({
          kind: "invitationId",
          invitationId: workspace.invitationId,
          workspaceId: workspace.workspaceId,
          workspaceName: workspace.workspaceName,
        });
        return;
      }
      goToInbox();
      void accountCache.invalidateQueries({
        queryKey: workspacesQueryKeys.inbox(pushService.origin),
      });
      return;
    }
    const computer = bot?.environmentId ?? environmentId;
    if (computer) prewarmMobileNotification(pushService, computer);
    if (bot) {
      setNav((current) =>
        openBotFromPush(current, {
          ref: { environmentId: bot.environmentId, botId: bot.botId },
          environmentName: bot.botName,
          online: true,
        }),
      );
      dismissDetailOverlays();
      return;
    }
    goToInbox();
    setVerification(
      target && environmentId ? { environmentId, target, ...(reply && { reply }) } : undefined,
    );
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
  const showHome = !hasDetail;
  const terminalVisible = topTerminal !== undefined && !(layout.split && inlineReply !== undefined);
  // In split mode, Spaces polls only when expanded; in narrow windows, only when the Spaces root tab is visible (SIGO-195 review A9).
  const spacesActive = spacesPollingActive({
    foreground: foreground.active,
    split: layout.split,
    spacesOpen,
    tab: nav.tab,
    showHome,
  });

  const home = service ? (
    <AccountHome
      key={`${service.origin}:${paired?.nonce ?? 0}`}
      service={service}
      split={layout.split}
      selected={layout.split && terminalVisible ? topTerminal.link.reference : undefined}
      selectedBot={layout.split && topBot ? topBot.ref : undefined}
      currentEnvironmentId={
        topTerminal?.link.reference.environmentId ??
        topBot?.ref.environmentId ??
        (top?.kind === "space" ? top.target.environmentId : undefined)
      }
      viewed={
        terminalVisible &&
        topTerminal &&
        viewed &&
        sameTerminalReference(topTerminal.link.reference, viewed)
          ? viewed
          : undefined
      }
      onInlineReply={layout.split ? setInlineReply : undefined}
      active={foreground.active}
      spacesActive={spacesActive}
      networkEpoch={network.reconnectEpoch}
      spacesOpen={spacesOpen}
      onSpacesOpen={setSpacesOpen}
      tab={nav.tab}
      onTab={(nextTab) => setNav((current) => selectMobileTab(current, nextTab))}
      verification={verification}
      initialComputer={paired?.computer}
      onScan={() => setPairing({})}
      onChangeService={serviceChoice.choose}
      onSignedIn={handleSignedIn}
      onViewerChange={setViewerInfo}
      activeWorkspace={activeWorkspace}
      onWorkspaceJoined={(workspace) =>
        setActiveWorkspace({ id: workspace.id, name: workspace.name })
      }
      onOpenWorkspaceJoin={(nextTarget) => {
        setWorkworkspaceJoinService(service);
        setWorkspaceJoin(nextTarget);
      }}
      onActiveWorkspaceRemoved={(workspaceName) => {
        setActiveWorkspace(undefined);
        setWorkworkspaceJoinService(service);
        setWorkspaceJoin({ kind: "removed", workspaceName });
      }}
      onOpenBot={selectBotFromHome}
      onOpenSpace={selectSpaceFromHome}
      onOpenTerminal={(reference, viaInbox, title, place) =>
        selectTerminalFromHome(
          terminalLink(service, reference.environmentId, reference),
          viaInbox,
          title,
          place,
        )
      }
    />
  ) : (
    <View style={styles.screen}>
      <View style={styles.form}>
        <Card className="gap-3">
          <Text accessibilityRole="header" className="text-title-lg font-semibold text-fg">
            Connect to a Sigo service
          </Text>
          <ServiceForm onChoose={serviceChoice.choose} />
        </Card>
      </View>
    </View>
  );

  function renderDetailContent(entry: MobileDetailEntry, isTop: boolean, entryVisible: boolean) {
    if (entry.kind === "space") {
      if (!service) return null;
      return (
        <SpaceDetailScreenHost
          service={service}
          target={entry.target}
          active={foreground.active && entryVisible}
          networkEpoch={network.reconnectEpoch}
          onBack={popDetail}
          onOpenTerminal={(reference, title, place) =>
            selectTerminalFromSpace(
              terminalLink(service, reference.environmentId, reference),
              title,
              place,
            )
          }
        />
      );
    }
    if (entry.kind === "bot") {
      if (!service) return null;
      return (
        <BotChatScreen
          service={service}
          environmentId={entry.ref.environmentId}
          environmentName={entry.environmentName}
          online={entry.online}
          botId={entry.ref.botId}
          active={foreground.active && entryVisible}
          tablet={layout.split}
          now={now}
          onOpenTerminal={(reference, title) =>
            selectTerminalFromBot(terminalLink(service, reference.environmentId, reference), title)
          }
          onDeleted={popDetail}
        />
      );
    }
    return (
      <TerminalScreen
        link={entry.link}
        title={entry.title ?? entry.link.reference.address}
        place={entry.place}
        active={foreground.active && isTop && !push.pending}
        resume={foreground.resume}
        networkEpoch={network.reconnectEpoch}
        fromInbox={entry.fromInbox}
        onViewing={(viewing) =>
          setViewed((previous) =>
            viewing
              ? entry.link.reference
              : previous && sameTerminalReference(entry.link.reference, previous)
                ? undefined
                : previous,
          )
        }
        tablet={layout.split}
        headerHidden={!layout.split && width > height && keyboardVisible}
        visible={entryVisible}
        onInbox={goToInbox}
        onSpaces={goToSpaces}
        keyboardInput={layout.split && entryVisible}
      />
    );
  }

  const pushBanner = push.failed ? (
    <View style={styles.alert}>
      <Callout tone="destructive" alert testID="push-decrypt-error">
        Unable to decrypt this notification. Check Inbox to view it.
      </Callout>
    </View>
  ) : null;

  const narrowScreens: MobileStackEntry[] = layout.split
    ? []
    : nav.stack.flatMap((entry, index) => {
        const isTop = index === nav.stack.length - 1;
        const content = renderDetailContent(entry, isTop, isTop);
        if (!content) return [];
        return [{ key: entry.key, content, header: detailPageHeader(entry) }];
      });

  const workspaceJoinOverlay = joinService ? (
    <WorkspaceJoinSheet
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

  if (!layout.split) {
    return (
      <View style={styles.root}>
        <MobileScreenStack
          root={
            <>
              {/* Signed in, the root has no top padding (tab pages own native bars), so the banner pads the status bar. */}
              {pushBanner && (
                <SafeAreaView edges={signedIn ? ["top"] : []}>{pushBanner}</SafeAreaView>
              )}
              {home}
            </>
          }
          rootTitle={mobileRootTitle(nav.tab)}
          rootSafeArea={!signedIn}
          screens={narrowScreens}
          onDismiss={dismissDetail}
        />
        {workspaceJoinOverlay}
      </View>
    );
  }

  return (
    <ScreenStack style={styles.root}>
      <ScreenStackItem
        key="split-root"
        screenId="split-root"
        activityState={2}
        style={StyleSheet.absoluteFill}
        headerConfig={HIDDEN_SPLIT_ROOT_HEADER}
        gestureEnabled={false}
        fullScreenSwipeEnabled={false}
      >
        {/* No top edge: each column's native bar owns the status bar inset, so its Liquid Glass and scroll edge effect
            extend under the status bar like the phone bars (decision 0126 §6). */}
        <SafeAreaView style={styles.root} edges={["bottom", "left", "right"]}>
          <ShellKeyboardAvoidingView style={styles.screen}>
            {pushBanner && <SafeAreaView edges={["top"]}>{pushBanner}</SafeAreaView>}
            <SplitShell
              layout={layout}
              showSidebar
              // Each column has its own pinned native bar (decision 0126 §6), declared here from the first frame and refined
              // by the pages inside through the page header slot, exactly like the phone stack. The sidebar pages add the
              // jump search, the Computer filter, and Settings.
              sidebar={
                <PageStack screenId="sidebar" header={SIDEBAR_HEADER}>
                  {home}
                </PageStack>
              }
              detail={
                <>
                  {nav.stack.map((entry, index) => {
                    const isTop = index === nav.stack.length - 1;
                    const entryVisible = isTop && inlineReply === undefined;
                    const content = renderDetailContent(entry, isTop, entryVisible);
                    if (!content) return null;
                    return (
                      <View key={entry.key} style={entryVisible ? styles.screen : styles.hidden}>
                        {/* Same description as the phone page; the detail column is a root, so no back button. */}
                        <PageStack
                          screenId={entry.key}
                          header={{ ...detailPageHeader(entry), hideBackButton: true }}
                        >
                          {content}
                        </PageStack>
                      </View>
                    );
                  })}
                  {inlineReply && service && (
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
                  )}
                  {!hasDetail && !inlineReply && (
                    <PageStack screenId="detail-empty" header={EMPTY_DETAIL_HEADER}>
                      <NoTerminalSelected />
                    </PageStack>
                  )}
                </>
              }
            />
            {workspaceJoinOverlay}
          </ShellKeyboardAvoidingView>
        </SafeAreaView>
      </ScreenStackItem>
      <ScreenModalOutlet />
    </ScreenStack>
  );
}

const HIDDEN_SPLIT_ROOT_HEADER = hiddenHeaderConfig();

/** iPad sidebar column bar: Inbox is the column's main list (the Bots and Spaces sections sit around it). */
const SIDEBAR_HEADER: PageHeader = { title: "Inbox", titleMode: "large" };
/** iPad detail column with nothing selected: an empty pinned bar keeps both column tops aligned. */
const EMPTY_DETAIL_HEADER: PageHeader = { title: "", hideBackButton: true };

/**
 * First-frame native bar of a detail page (decision 0126), shared by the phone stack and the iPad detail column, so
 * measured content (the PTY viewport) never jumps: Terminal (SIGO-661) refines it with the live title, view switch,
 * and More; Bot chat (SIGO-659) adds the Bot name capsule.
 */
function detailPageHeader(entry: MobileDetailEntry): PageHeader {
  if (entry.kind === "bot") return { title: "Bot" };
  if (entry.kind === "space") {
    const subtitle = [entry.target.branch, entry.target.computerName].filter(Boolean).join(" · ");
    return spaceDetailPageHeader({ title: entry.target.spaceName, subtitle });
  }
  return terminalPageHeader({
    title: entry.title ?? entry.link.reference.address,
    subtitle: terminalPlaceSubtitle(
      entry.place,
      entry.link.reference.address,
      entry.link.reference.coreId,
    ),
  });
}

function SpaceDetailScreenHost({
  service,
  target,
  active,
  networkEpoch,
  onBack,
  onOpenTerminal,
}: {
  readonly service: URL;
  readonly target: OpenedSpaceTarget;
  readonly active: boolean;
  readonly networkEpoch: number;
  readonly onBack: () => void;
  readonly onOpenTerminal: (
    reference: TerminalReference,
    title: string,
    place?: TerminalPlace,
  ) => void;
}) {
  const inboxes = useStore(accountInboxesStore, (value) => value);
  return (
    <SpaceDetailScreen
      service={service}
      target={target}
      inboxes={inboxes}
      active={active}
      networkEpoch={networkEpoch}
      onBack={onBack}
      onOpenTerminal={onOpenTerminal}
    />
  );
}

/** Server state cache (My computers, open computer, approve request), using React Query like Web. */
const queryClient = createSigoQueryClient();
bindMobileAccessQueries(queryClient);
restoreMobileAccessFences();

export function Sigo() {
  const [signals] = useState(createAppSignals);
  useEffect(() => signals.attach(), [signals]);
  return (
    <AppSignalsContext value={signals}>
      <MobileStartup />
    </AppSignalsContext>
  );
}

function MobileStartup() {
  const fontsReady = useAppFonts();
  const [launch, setLaunch] = useState<ReturnType<typeof resolveMobileLaunch>>();
  const stopStartupLinks = useRef<() => void>(undefined);
  const ready = fontsReady && launch !== undefined;

  useEffect(() => {
    let active = true;
    let migrated = false;
    let incoming: string | undefined;

    function settle(url: string | null, notification: boolean) {
      setLaunch(resolveMobileLaunch(url, notification, loadServiceChoice()));
    }

    const urls = Linking.addEventListener("url", ({ url }) => {
      incoming = url;
      if (migrated) settle(url, false);
    });
    const stop = () => urls.remove();
    stopStartupLinks.current = stop;
    void Promise.all([migrateMobilePreferences(), Linking.getInitialURL().catch(() => null)]).then(
      ([, initial]) => {
        if (!active) return;
        migrated = true;
        settle(
          incoming ?? initial ?? null,
          incoming === undefined && getLastNotificationResponse() != null,
        );
      },
    );
    return () => {
      active = false;
      stopStartupLinks.current?.();
      stopStartupLinks.current = undefined;
    };
  }, []);

  useEffect(() => {
    if (!ready) return;
    stopStartupLinks.current?.();
    stopStartupLinks.current = undefined;
  }, [ready]);

  if (!ready) return null;
  return (
    <GestureHandlerRootView style={styles.root}>
      <QueryClientProvider client={queryClient}>
        <ThemeProvider>
          <SafeAreaProvider>
            <KeyboardProvider>
              <SheetPresenceProvider>
                <ScreenModalHostProvider>
                  <MobileScreen launch={launch} />
                </ScreenModalHostProvider>
              </SheetPresenceProvider>
            </KeyboardProvider>
          </SafeAreaProvider>
        </ThemeProvider>
      </QueryClientProvider>
    </GestureHandlerRootView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  screen: { flex: 1 },
  hidden: { display: "none" },
  alert: { paddingHorizontal: 16, paddingVertical: 8 },
  form: { padding: 16, gap: 12 },
});
