import { readAddDeviceLink, type AddDeviceCode } from "@sigo/access/contract";
import { resetServiceAccountQueries } from "@sigo/accounts/headless";
import { createSigoQueryClient } from "@sigo/state/react";
import {
  sameTerminalReference,
  shownTitle,
  type TerminalReference,
} from "@sigo/terminals/contract";
import {
  focusManager,
  onlineManager,
  QueryClientProvider,
  useQueryClient,
} from "@tanstack/react-query";
import { getLastNotificationResponse } from "expo-notifications";
import { deleteItemAsync, getItemAsync, setItemAsync } from "expo-secure-store";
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
  useForeground,
  useKeyboardVisible,
  useNetworkReconnect,
  usePushResponses,
  type PushInbox,
} from "./app-signals.ts";
import { BotChatScreen } from "./bots/bot-chat-screen.tsx";
import type { SelectedBotRef } from "./bots/bots-list-screen.tsx";
import { useEnvironmentProjection } from "./environment/environment-projection.ts";
import type { AccessRefusal } from "./environment/join.ts";
import { relayConnectionFor } from "./environment/relay.ts";
import type { HomeTab } from "./home-tabs.tsx";
import { parseInboxLink } from "./inbox/inbox-link.ts";
import { useNow, type InboxVerification, type InlineQuickReply } from "./inbox/inbox-screen.tsx";
import { folderName, terminalPlace } from "./inbox/inbox-view.ts";
import { QuickReply } from "./inbox/quick-reply.tsx";
import { useMobileBack } from "./mobile-back.ts";
import { useAppFonts } from "./platform/theme/fonts.ts";
import { ThemeProvider } from "./platform/theme/ThemeProvider.tsx";
import { SplitShell } from "./split/split-shell.tsx";
import { NoTerminalSelected, TerminalDetailHeader } from "./split/terminal-detail-header.tsx";
import { useSplitLayout } from "./split/use-split-layout.ts";
import type { TerminalClipboardOperation } from "./terminal-clipboard-operation.ts";
import {
  openTerminalLink,
  reuseTerminalLink,
  terminalLink,
  terminalPlaceSubtitle,
  type TerminalLink,
  type TerminalPlace,
} from "./terminal-link.ts";
import { TerminalObserver } from "./terminal-observer.tsx";
import { Button, Callout, Card, FormScrollView, Header } from "./ui/index.ts";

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
  const environment = relayConnectionFor(link.service, link.environmentId);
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

  if (refusal)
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
            {refusalMessages[refusal]}
          </Callout>
          {pasteNotice && (
            <Callout tone="warning" alert testID="terminal-paste-notice">
              {pasteNotice}
            </Callout>
          )}
          <Button
            variant="ghost"
            onPress={() => {
              setRefusal(undefined);
              projection.retry();
              setAttempt((current) => current + 1);
            }}
          >
            Reconnect
          </Button>
        </FormScrollView>
      </View>
    );

  return (
    <TerminalObserver
      // Keep key and mount across backgrounding and reconnects: preserve the last native terminal frame until the new generation's first frame is ready.
      active={active}
      link={link}
      environment={environment}
      environmentState={projection.state}
      title={projection.terminal?.name || shownTitle(projection.terminal?.title ?? "") || title}
      place={folder ? { ...place, folder } : place}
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
      onAccessRequired={(reason) => setRefusal(reason ?? "grant_rejected")}
      onRetry={() => {
        projection.reconnectNow();
        setAttempt((current) => current + 1);
      }}
      reconnectToken={attempt + resume + networkEpoch}
      keyboardInput={keyboardInput}
    />
  );
}

const LAST_TERMINAL_LINK = "sigo.last-terminal-link";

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

function MobileScreen() {
  const accountCache = useQueryClient();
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
  const [link, setLink] = useState<TerminalLink>();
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
  const [overlay, setOverlay] = useState(false);
  const [tab, setTab] = useState<HomeTab>("inbox");
  /** Expanded state of the Spaces section on wide windows (iPad); collapsing stops layout polling (SIGO-195 review A9). */
  const [spacesOpen, setSpacesOpen] = useState(true);
  const [verification, setVerification] = useState<InboxVerification>();
  const push = usePushResponses(foreground.active, openPush);
  const selected = useRef(false);
  const savingLink = useRef(Promise.resolve());
  const serviceChoice = useServiceChoice();
  const service = serviceChoice.service;
  /** Pairing screen: undefined when closed; code is the QR payload opened from the system camera via deep link. */
  const [pairing, setPairing] = useState<{ code?: AddDeviceCode }>();
  /** Computer to open directly after QR pairing; nonce remounts "My computers" to open it. */
  const [paired, setPaired] = useState<{ computer: OpenedComputer; nonce: number }>();

  /** Sign in and connect: switch first if the QR belongs to another service, then sign in, verify public key, and redeem the ticket. */
  async function confirmPairing(code: AddDeviceCode) {
    const target = new URL(code.service);
    if (service?.origin !== target.origin) serviceChoice.choose(target);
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
    selected.current = true;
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
    // Write sequentially to avoid restoring a stale reference when opening another link quickly.
    savingLink.current = savingLink.current
      .then(() =>
        next ? setItemAsync(LAST_TERMINAL_LINK, next.href) : deleteItemAsync(LAST_TERMINAL_LINK),
      )
      .catch(() => undefined);
  }

  function selectBot(ref: SelectedBotRef, environmentName: string, online: boolean) {
    selected.current = true;
    setActiveBot({ ref, environmentName, online });
    setInlineReply(undefined);
    setOverlay(false);
    setVerification(undefined);
    push.dismiss();
  }

  /** Tap notification: switch to the push's service, open Bot conversation or Inbox verification. */
  function openPush({ service: pushService, environmentId, target, reply, bot }: PushInbox) {
    if (service?.origin !== pushService.origin) serviceChoice.choose(pushService);
    if (bot) {
      setTab("bots");
      selectBot({ environmentId: bot.environmentId, botId: bot.botId }, bot.botName, true);
      return;
    }
    setActiveBot(undefined);
    setTab("inbox");
    setOverlay(true);
    setVerification(target && { environmentId, target, ...(reply && { reply }) });
  }

  function open(input: string, current: URL | undefined = service) {
    // Tapped from lock-screen Live Activity (`sigo://inbox` or `sigo://inbox?group=attention`): open Inbox.
    if (parseInboxLink(input) !== null) {
      selected.current = true;
      setActiveBot(undefined);
      setTab("inbox");
      setOverlay(true);
      return;
    }
    // System camera scanned desktop "Add phone" QR code: open pairing confirmation (service follows the QR code and switches on confirm).
    const code = readAddDeviceLink(input);
    if (code) {
      selected.current = true;
      setPairing({ code });
      return;
    }
    // Do not open deep links belonging to another service or incomplete ones; stay on the current screen.
    const parsed = openTerminalLink(input, current);
    if (parsed) selectLink(parsed);
  }

  const openIncoming = useEffectEvent(open);

  // Deep links: open incoming links directly while running; on cold start open initial URL, otherwise restore the last terminal (yielding to initial push if launched from a notification).
  useEffect(() => {
    let current = true;
    const urls = Linking.addEventListener("url", ({ url }) => openIncoming(url));
    const initialPush = getLastNotificationResponse();
    async function restoreLink() {
      // Relay links only accept the current service; service choice may still be loading at startup, so read it once here.
      const [url, chosen] = await Promise.all([Linking.getInitialURL(), loadServiceChoice()]);
      if (!current || selected.current) return;
      if (url && !initialPush) {
        openIncoming(url, chosen);
        return;
      }
      const stored = await getItemAsync(LAST_TERMINAL_LINK);
      if (current && !selected.current && stored) setLink(openTerminalLink(stored, chosen));
    }
    void restoreLink().catch(() => undefined);
    return () => {
      current = false;
      urls.remove();
    };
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

  const home =
    serviceChoice.ready &&
    (service ? (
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
        onSignedIn={setSignedIn}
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
    ));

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
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

/** Server state cache (My computers, open computer, approve request), using React Query like Web. */
const queryClient = createSigoQueryClient();

export function Sigo() {
  const fontsReady = useAppFonts();
  if (!fontsReady) return null;
  return (
    <GestureHandlerRootView style={styles.root}>
      <QueryClientProvider client={queryClient}>
        <ThemeProvider>
          <SafeAreaProvider>
            <MobileScreen />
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
