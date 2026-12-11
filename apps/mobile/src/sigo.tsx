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
import {
  KeyboardAvoidingView,
  Linking,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";

import { AccountHome, type OpenedComputer } from "./account/account-home.tsx";
import { addThisPhone } from "./account/add-device.ts";
import { refusalMessages } from "./account/computer-screen.tsx";
import { PairScreen } from "./account/pair-screen.tsx";
import { loadServiceChoice } from "./account/service-choice.ts";
import { ServiceForm } from "./account/service-switch.tsx";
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
import { reconnectMobileEnvironment, relayConnectionFor } from "./environment/relay.ts";
import type { HomeTab } from "./home-tabs.tsx";
import { useNow, type InboxVerification, type InlineQuickReply } from "./inbox/inbox-screen.tsx";
import { folderName, terminalPlace } from "./inbox/inbox-view.ts";
import { QuickReply } from "./inbox/quick-reply.tsx";
import { useMobileBack } from "./mobile-back.ts";
import { readMobileLink, resolveMobileLaunch } from "./mobile-launch.ts";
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
  TerminalDetailHeader,
  type TerminalView,
} from "./split/terminal-detail-header.tsx";
import { useSplitLayout } from "./split/use-split-layout.ts";
import {
  chooseTerminalView,
  lastTerminalStore,
  migrateMobilePreferences,
  terminalViewKey,
  terminalViewsStore,
} from "./storage/preferences-storage.ts";
import { hasChatSource, TerminalChat } from "./terminal-chat.tsx";
import type { TerminalClipboardOperation } from "./terminal-clipboard-operation.ts";
import {
  reuseTerminalLink,
  terminalLink,
  terminalPlaceSubtitle,
  type TerminalLink,
  type TerminalPlace,
} from "./terminal-link.ts";
import { TerminalObserver } from "./terminal-observer.tsx";
import { Button, Callout, Card, FormScrollView, Header } from "./ui/index.ts";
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
  /** iPad split layout: left-aligned header with no back button. */
  tablet: boolean;
  /** Hide header in phone landscape when the keyboard is shown. */
  headerHidden: boolean;
  visible: boolean;
  onInbox: () => void;
  onSpaces: () => void;
  onViewing: (viewing: boolean) => void;
  /** iPad split layout: terminal view receives hardware keyboard directly; first keypress triggers implicit take control. */
  keyboardInput: boolean;
}) {
  const [attempt, setAttempt] = useState(0);
  const [refusal, setRefusal] = useState<AccessRefusal>();
  const [draft, setDraft] = useState("");
  const [replyUnconfirmed, setReplyUnconfirmed] = useState(false);
  const [reauthorized, setReauthorized] = useState<EnvironmentConnection>();
  const environment = reauthorized ?? relayConnectionFor(link.service, link.environmentId);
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
  useEffect(() => {
    const forgetDraft = () => {
      setDraft("");
      setReplyUnconfirmed(false);
      setPasteNotice("");
      latestPaste.current = undefined;
    };
    accessSignal?.addEventListener("abort", forgetDraft, { once: true });
    return () => accessSignal?.removeEventListener("abort", forgetDraft);
  }, [accessSignal]);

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
  if (accessRefusal)
    return (
      <View style={styles.screen}>
        <TerminalDetailHeader
          layout={tablet ? "tablet" : "phone"}
          title={title}
          subtitle={terminalPlaceSubtitle(place, link.reference.address, link.reference.coreId)}
          onBack={tablet ? undefined : onInbox}
        />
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
  if (view === "chat")
    return (
      <TerminalChat
        environment={environment}
        reference={link.reference}
        cwd={projection.terminal?.cwd}
        active={active}
        onTerminal={() => chooseTerminalView(link.reference, "terminal")}
        onInbox={onInbox}
        onViewing={onViewing}
        header={
          headerHidden ? null : (
            <TerminalDetailHeader
              layout={tablet ? "tablet" : "phone"}
              title={viewTitle}
              subtitle={terminalPlaceSubtitle(
                shownPlace,
                link.reference.address,
                link.reference.coreId,
              )}
              onBack={tablet ? undefined : onInbox}
              view={viewSwitch}
            />
          )
        }
      />
    );

  return (
    <TerminalObserver
      // Keep key and mount across backgrounding and reconnects: preserve the last native terminal frame until the new generation's first frame is ready.
      active={active}
      link={link}
      environment={environment}
      environmentState={projection.state}
      title={viewTitle}
      place={shownPlace}
      view={viewSwitch}
      hint={fromInbox ? "Check the request in the terminal before sending a reply." : undefined}
      draft={draft}
      setDraft={setDraft}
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
      onInbox={onInbox}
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

function saveLastTerminal(link: TerminalLink | undefined) {
  try {
    lastTerminalStore.setState(link?.href ?? null);
  } catch {
    // Keep the live terminal open when the app cannot save a restore point.
  }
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

function MobileScreen({ launch }: { launch: ReturnType<typeof resolveMobileLaunch> }) {
  const accountCache = useQueryClient();
  const { destination } = launch;
  const initialLink = destination?.kind === "terminal" ? destination.link : undefined;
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
  const [link, setLink] = useState(initialLink);
  /** Active Bot conversation (full-screen on phone, right pane on iPad). */
  const [activeBot, setActiveBot] = useState<{
    readonly ref: SelectedBotRef;
    readonly environmentName: string;
    readonly online: boolean;
  }>();
  const now = useNow();
  /** Terminal title known at open time; deep links and cold-start restore lack a title and fall back to address. */
  const [linkTitle, setLinkTitle] = useState<string>();
  /** Working directory and computer name known at open time; header subtitle falls back to address · core when absent. */
  const [linkPlace, setLinkPlace] = useState<TerminalPlace>();
  /** Inline quick reply open in the iPad right pane. */
  const [inlineReply, setInlineReply] = useState<InlineQuickReply>();
  const [fromInbox, setFromInbox] = useState(false);
  const [viewed, setViewed] = useState<TerminalReference>();
  /** When a terminal is open, home (Inbox / Spaces) overlays it; the terminal stays mounted so drafts are preserved. */
  const [overlay, setOverlay] = useState(destination?.kind === "inbox");
  const [tab, setTab] = useState<HomeTab>("inbox");
  /** Expanded state of the Spaces section on wide windows (iPad); collapsing stops layout polling (SIGO-195 review A9). */
  const [spacesOpen, setSpacesOpen] = useState(true);
  const [verification, setVerification] = useState<InboxVerification>();
  const [workspaceJoin, setWorkspaceJoin] = useState<MobileWorkspaceJoinTarget | undefined>(
    destination?.kind === "workspace_join"
      ? { kind: "token", token: destination.token, source: destination.source }
      : undefined,
  );
  const [workspaceJoinService, setWorkspaceJoinService] = useState<URL | undefined>(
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
          setLink(undefined);
          setLinkTitle(undefined);
          setLinkPlace(undefined);
          setActiveBot(undefined);
          setInlineReply(undefined);
          setVerification(undefined);
          setViewed(undefined);
          setPaired(undefined);
          setActiveWorkspace(undefined);
        } else {
          setActiveBot((current) =>
            current?.ref.environmentId === scope.environmentId ? undefined : current,
          );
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
    selectLink(undefined);
    setTab("spaces");
    setPairing(undefined);
    setPaired((current) => ({
      computer: { id: code.environmentId, name: code.computer },
      nonce: (current?.nonce ?? 0) + 1,
    }));
  }

  function selectLink(
    next: TerminalLink | undefined,
    viaInbox = false,
    title?: string,
    place?: TerminalPlace,
  ) {
    // Reuse the existing link object when href matches so observation streams and take-control receipts are not recreated on reopening the same terminal (SIGO-202 A3).
    setLink((current) => reuseTerminalLink(current, next));
    setActiveBot(undefined);
    setLinkTitle(title);
    setLinkPlace(place);
    setInlineReply(undefined);
    setFromInbox(viaInbox);
    setOverlay(false);
    setVerification(undefined);
    push.dismiss();
    saveLastTerminal(next);
  }

  function selectBot(ref: SelectedBotRef, environmentName: string, online: boolean) {
    setActiveBot({ ref, environmentName, online });
    setInlineReply(undefined);
    setOverlay(false);
    setVerification(undefined);
    push.dismiss();
  }

  function handleSignedIn(nextSignedIn: boolean) {
    setSignedIn(nextSignedIn);
    if (nextSignedIn && pendingJoinAfterSignIn) {
      setWorkspaceJoin(pendingJoinAfterSignIn.target);
      setWorkspaceJoinService(pendingJoinAfterSignIn.service);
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
        setWorkspaceJoinService(pushService);
        setWorkspaceJoin({
          kind: "invitationId",
          invitationId: workspace.invitationId,
          workspaceId: workspace.workspaceId,
          workspaceName: workspace.workspaceName,
        });
        return;
      }
      setActiveBot(undefined);
      setTab("inbox");
      setOverlay(true);
      void accountCache.invalidateQueries({
        queryKey: workspacesQueryKeys.inbox(pushService.origin),
      });
      return;
    }
    if (bot) {
      setTab("bots");
      selectBot({ environmentId: bot.environmentId, botId: bot.botId }, bot.botName, true);
      return;
    }
    setActiveBot(undefined);
    setTab("inbox");
    setOverlay(true);
    setVerification(
      target && environmentId ? { environmentId, target, ...(reply && { reply }) } : undefined,
    );
  }

  const openIncoming = useEffectEvent((input: string) => {
    const next = readMobileLink(input, service);
    if (next?.kind === "inbox") {
      setActiveBot(undefined);
      setTab("inbox");
      setOverlay(true);
    } else if (next?.kind === "workspace_join") {
      if (next.service && service?.origin !== next.service.origin) {
        serviceChoice.choose(next.service);
      }
      setWorkspaceJoinService(next.service ?? service);
      setWorkspaceJoin({ kind: "token", token: next.token, source: next.source });
    } else if (next?.kind === "pair") {
      setPairing({ code: next.code });
    } else if (next?.kind === "terminal") {
      selectLink(next.link);
    }
  });

  useEffect(() => {
    if (launch.fromLink && initialLink) saveLastTerminal(initialLink);
  }, [launch.fromLink, initialLink]);

  useEffect(() => {
    const urls = Linking.addEventListener("url", ({ url }) => openIncoming(url));
    return () => urls.remove();
  }, []);

  // Hardware back on phones is handled by the home shell: pairing -> close overlay to terminal -> terminal back to Inbox -> OS.
  // Terminal screen no longer registers back so it cannot swallow presses when home overlays it (SIGO-202 A1).
  useMobileBack({
    enabled: !layout.split,
    pairing: pairing !== undefined,
    hasTerminal: link !== undefined || activeBot !== undefined,
    overlay,
    onClosePairing: () => setPairing(undefined),
    onCloseOverlay: () => setOverlay(false),
    onOpenInbox: () => {
      if (activeBot) {
        setActiveBot(undefined);
        setTab("bots");
        setOverlay(true);
        return;
      }
      setTab("inbox");
      setOverlay(true);
    },
  });

  if (pairing)
    return (
      <PairScreen
        initialCode={pairing.code}
        onClose={() => setPairing(undefined)}
        onConfirm={confirmPairing}
      />
    );

  // Narrow window: when a terminal or Bot is open, home (Inbox / Bots / Spaces) overlays it; in split layout both panes are visible simultaneously with no overlay.
  const hasDetail = link !== undefined || activeBot !== undefined;
  const showHome = !hasDetail || overlay;
  const botVisible = activeBot !== undefined && (layout.split ? !inlineReply : !overlay);
  const terminalVisible = !botVisible && (layout.split ? !inlineReply : !overlay);
  // In split layout, inline reply only covers the detail view while keeping stream and input state; narrow windows pause the stream only when covered by home.
  const terminalActive = layout.split ? !activeBot : terminalVisible;
  // In split mode, Spaces polls only when expanded; in narrow windows, only when the Spaces tab overlays the terminal (reviewer N7, SIGO-195 review A9).
  const spacesActive = spacesPollingActive({
    foreground: foreground.active,
    split: layout.split,
    spacesOpen,
    tab,
    showHome,
  });

  const home = service ? (
    <AccountHome
      key={`${service.origin}:${paired?.nonce ?? 0}`}
      service={service}
      split={layout.split}
      selected={layout.split && !activeBot ? link?.reference : undefined}
      selectedBot={layout.split ? activeBot?.ref : undefined}
      viewed={
        terminalVisible && link && viewed && sameTerminalReference(link.reference, viewed)
          ? viewed
          : undefined
      }
      onInlineReply={layout.split ? setInlineReply : undefined}
      active={foreground.active}
      spacesActive={spacesActive}
      networkEpoch={network.reconnectEpoch}
      spacesOpen={spacesOpen}
      onSpacesOpen={setSpacesOpen}
      tab={tab}
      onTab={setTab}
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
        setWorkspaceJoinService(service);
        setWorkspaceJoin(nextTarget);
      }}
      onActiveWorkspaceRemoved={(workspaceName) => {
        setActiveWorkspace(undefined);
        setWorkspaceJoinService(service);
        setWorkspaceJoin({ kind: "removed", workspaceName });
      }}
      onOpenBot={selectBot}
      onOpenTerminal={(reference, viaInbox, title, place) =>
        selectLink(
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

  return (
    <SafeAreaView
      style={styles.root}
      edges={
        showHome && !layout.split && signedIn
          ? ["top", "left", "right"]
          : ["top", "bottom", "left", "right"]
      }
    >
      <KeyboardAvoidingView behavior="padding" style={styles.screen}>
        {push.failed && (
          <View style={styles.alert}>
            <Callout tone="destructive" alert testID="push-decrypt-error">
              Unable to decrypt this notification. Check Inbox to view it.
            </Callout>
          </View>
        )}
        <SplitShell
          layout={layout}
          showSidebar={showHome}
          sidebar={
            <>
              {!layout.split && link && overlay && (
                <Header
                  title=""
                  left={
                    <Button size="small" variant="secondary" onPress={() => setOverlay(false)}>
                      Back to terminal
                    </Button>
                  }
                />
              )}
              {home}
            </>
          }
          detail={
            <>
              {activeBot && service && (
                <View style={botVisible ? styles.screen : styles.hidden}>
                  <BotChatScreen
                    key={`${activeBot.ref.environmentId}:${activeBot.ref.botId}`}
                    service={service}
                    environmentId={activeBot.ref.environmentId}
                    environmentName={activeBot.environmentName}
                    online={activeBot.online}
                    botId={activeBot.ref.botId}
                    active={foreground.active && botVisible}
                    tablet={layout.split}
                    now={now}
                    onBack={() => {
                      setActiveBot(undefined);
                      setTab("bots");
                      setOverlay(true);
                    }}
                    onOpenTerminal={(reference, title) =>
                      selectLink(
                        terminalLink(service, reference.environmentId, reference),
                        false,
                        title,
                      )
                    }
                    onDeleted={() => {
                      setActiveBot(undefined);
                      setTab("bots");
                      setOverlay(true);
                    }}
                  />
                </View>
              )}
              {link && (
                <View style={terminalVisible ? styles.screen : styles.hidden}>
                  <TerminalScreen
                    key={link.href}
                    link={link}
                    title={linkTitle ?? link.reference.address}
                    place={linkPlace}
                    active={foreground.active && terminalActive && !push.pending}
                    resume={foreground.resume}
                    networkEpoch={network.reconnectEpoch}
                    fromInbox={fromInbox}
                    onViewing={(viewing) =>
                      setViewed((previous) =>
                        viewing
                          ? link.reference
                          : previous && sameTerminalReference(link.reference, previous)
                            ? undefined
                            : previous,
                      )
                    }
                    tablet={layout.split}
                    headerHidden={!layout.split && width > height && keyboardVisible}
                    visible={terminalVisible}
                    onInbox={() => {
                      setTab("inbox");
                      setOverlay(true);
                    }}
                    onSpaces={() => {
                      setTab("spaces");
                      setOverlay(true);
                    }}
                    keyboardInput={layout.split && terminalVisible}
                  />
                </View>
              )}
              {layout.split && inlineReply && service && (
                <InlineReplyPanel
                  service={service}
                  reply={inlineReply}
                  onClose={() => setInlineReply(undefined)}
                  onOpenTerminal={() =>
                    selectLink(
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
              )}
              {layout.split && !link && !activeBot && !inlineReply && <NoTerminalSelected />}
            </>
          }
        />
        {joinService && (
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
            onGoToInbox={() => {
              setActiveBot(undefined);
              setTab("inbox");
              setOverlay(true);
            }}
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
        )}
      </KeyboardAvoidingView>
    </SafeAreaView>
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
      const launch = resolveMobileLaunch(
        url,
        notification,
        loadServiceChoice(),
        lastTerminalStore.getState(),
      );
      const fallback =
        !launch.fromLink && launch.destination?.kind === "terminal"
          ? launch.destination.link
          : undefined;
      setLaunch(
        fallback &&
          mobileAccess.isClosed({
            origin: fallback.service.origin,
            environmentId: fallback.environmentId,
          })
          ? { destination: undefined, fromLink: false }
          : launch,
      );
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
            <SheetPresenceProvider>
              <MobileScreen launch={launch} />
            </SheetPresenceProvider>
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
