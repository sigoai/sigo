// Full-screen mobile BotConversation (board IOSBotChat page=chat; Decisions 0050, 0051, 0053).
// Features live streaming, collapsed activity expansion,
// top Bot name capsule opening the two-detent BotHomeSheet (phone) or collapsible right column (iPad),
// "Open terminal" handoff, in-app authenticated Live Preview WebView, and hold-to-dictate voice input (draft only).
import { isModelNotReady } from "@sigo/bots/client";
import {
  isBotFirstMessageState,
  localTaskHome,
  type BotDecisionCardView,
} from "@sigo/bots/contract";
import { unreadTasks, type LivePreviewTarget, type ReviewChangesRef } from "@sigo/bots/headless";
import { botComputerName } from "@sigo/model-access/headless";
import type { TerminalReference } from "@sigo/terminals/contract";
import { useRef, useState } from "react";
import { View } from "react-native";

import {
  mergeDictatedDraft,
  useVoiceDictation,
  type VoiceDictationBackend,
} from "../dictation/voice-dictation.ts";
import { usePageHeader } from "../page-header/page-header-slot.tsx";
import { usePageScrolled } from "../page-header/use-page-scrolled.ts";
import { useBotDraft } from "../terminal-drafts.ts";
import { useSheet } from "../ui/index.ts";
import type { FlashListRef } from "../ui/infra/flash-list/FlashList.ts";
import { BotChatComposer } from "./bot-chat-composer.tsx";
import { BotChatFailure, BotChatLoading } from "./bot-chat-loading.tsx";
import { BotChatNameCapsule } from "./bot-chat-name-capsule.tsx";
import { BotChatOverlays } from "./bot-chat-overlays.tsx";
import { BotChatTimeline, botTimelineItems, type BotTimelineItem } from "./bot-chat-timeline.tsx";
import { botHomeActions, botHomeTaskLinks } from "./bot-home-actions.ts";
import type { LocalTaskCardsHandle } from "./bot-local-task-cards.tsx";
import { BotModelSection, useCodingPlanSignIn } from "./bot-model-section.tsx";
import { BotOutsideSheet, BotOutsidePage } from "./bot-outside-conversation.tsx";
import { ConnectorsRow } from "./connectors/connectors-sheet.tsx";
import { useConnectorCards } from "./connectors/use-connector-cards.tsx";
import { LocalTaskChangesPage } from "./local-task-card.tsx";
import { useBotConversation } from "./use-bot-conversation.ts";
import { useBotHomeSheet } from "./use-bot-home-sheet.ts";
import { useBotTimelineScroll } from "./use-bot-timeline-scroll.ts";
import { useDiscoveryRefreshOnForeground } from "./use-discovery-refresh.ts";
import { useFreshStartNotice } from "./use-fresh-start-notice.ts";
import { useLivePreview } from "./use-live-preview.ts";
import { useMicHold } from "./use-mic-hold.ts";
import { useReplyAnnouncements } from "./use-reply-announcements.ts";

export interface BotChatScreenProps {
  readonly service: URL;
  readonly environmentId: string;
  readonly environmentName: string;
  /** The name a notification gave, until the Bot itself is read. */
  readonly botName?: string | undefined;
  readonly online?: boolean | undefined;
  readonly quotaExhausted?: boolean | undefined;
  readonly resetTimeLabel?: string | undefined;
  readonly botId: string;
  readonly active: boolean;
  /** iPad split layout: renders a collapsible right-hand Bot home column instead of a bottom sheet. */
  readonly tablet?: boolean | undefined;
  readonly now: number;
  readonly onOpenTerminal: (reference: TerminalReference, title?: string) => void;
  readonly onDeleted?: (() => void) | undefined;
  readonly onViewPlans?: (() => void) | undefined;
  readonly onMoveBackToLocal?: (() => void) | undefined;
  readonly onMoveToCloud?: (() => void) | undefined;
  /** Injectable voice dictation backend for deterministic component tests. */
  readonly voiceBackend?: VoiceDictationBackend | undefined;
}

export function BotChatScreen({
  service,
  environmentId,
  environmentName,
  botName,
  online = true,
  quotaExhausted: quotaExhaustedProp = false,
  resetTimeLabel,
  botId,
  active,
  tablet = false,
  now,
  onOpenTerminal,
  onDeleted,
  onViewPlans,
  onMoveBackToLocal,
  onMoveToCloud,
  voiceBackend,
}: BotChatScreenProps) {
  const [tabletHomeOpen, setTabletHomeOpen] = useState(false);
  const [homeSettingsOpen, setHomeSettingsOpen] = useState(false);
  const [draft, setDraft] = useBotDraft({
    serviceOrigin: service.origin,
    environmentId,
    botId,
  });
  const homeSheet = useBotHomeSheet(tablet, setDraft);
  const outsideSheet = useSheet<string>();
  const [outsideId, setOutsideId] = useState<string>();
  function openOutsideList() {
    void outsideSheet.present().then((outcome) => {
      if (outcome.status === "confirmed") setOutsideId(outcome.value);
    });
  }
  const [notice, setNotice] = useState<string | null>(null);
  const [stopNotice, setStopNotice] = useState<string | null>(null);
  const [changes, setChanges] = useState<ReviewChangesRef>();
  const list = useRef<FlashListRef<BotTimelineItem>>(null);
  const localTaskCards = useRef<LocalTaskCardsHandle>(null);
  const timeline = useBotTimelineScroll(list);
  const { scrolled, scrollProps } = usePageScrolled();

  const target = { service, environmentId, botId };
  const conv = useBotConversation({
    ...target,
    active,
    avoidWake: !online || quotaExhaustedProp,
    environmentName,
    now,
  });
  const voice = useVoiceDictation({
    backend: voiceBackend,
    onTranscript: (transcript) => {
      // Decision 0053: strictly transcribe into draft box; never auto-send.
      setDraft((current) => mergeDictatedDraft(current, transcript));
    },
  });
  const micHold = useMicHold(voice);
  const livePreview = useLivePreview({ conversation: conv, setNotice });

  const { liveConversation, state } = conv;
  const bot = state.bot;
  const freshNotice = useFreshStartNotice(bot);
  const listed = bot ?? conv.listedBot;
  const name = listed?.name ?? botName;
  const readOnly = !online || conv.readOnlySource === "snapshot";
  const connectorCards = useConnectorCards({
    ...target,
    bot: { id: botId, name: name ?? "The Bot" },
    computerName: environmentName,
    online,
    live: !readOnly,
  });
  const liveTurnId = state.activeTurn?.turnId;
  useReplyAnnouncements(active, liveConversation);
  // Model readiness stays current on its own: returning to the app refreshes discovery (ADR-0057).
  useDiscoveryRefreshOnForeground(service, environmentId);
  const codingPlanSignIn = useCodingPlanSignIn(
    service,
    environmentId,
    botComputerName(bot?.runtime),
    onOpenTerminal,
  );
  const modelSettings = bot && (
    <BotModelSection
      service={service}
      environmentId={environmentId}
      botId={bot.id}
      botName={bot.name}
      computerLabel={botComputerName(bot.runtime)}
      modelReadiness={state.modelReadiness}
      onOpenTerminal={handleOpenTerminalFromHome}
    />
  );
  const cardsById = new Map<string, BotDecisionCardView>(
    state.decisionCards.map((card) => [card.id, card]),
  );

  async function handleStop() {
    if (!state.activeTurn || conv.stopping || readOnly) return;
    setStopNotice(null);
    try {
      await conv.stopTurn(state.activeTurn.turnId);
    } catch (error) {
      setStopNotice(error instanceof Error ? error.message : "Could not stop the Bot. Try again.");
    }
  }

  async function handleSend() {
    const trimmed = draft.trim();
    if (!trimmed || conv.sending || !online) return;
    setNotice(null);
    setStopNotice(null);
    voice.clearTranscribedHint();
    setDraft("");
    try {
      await conv.sendMessage(trimmed);
    } catch (error: unknown) {
      setDraft(trimmed);
      // A send refused for a Bot model that is not Ready adds nothing; the fix card shows instead.
      if (isModelNotReady(error)) return;
      setNotice("Could not send message. Please check your connection and try again.");
    }
  }

  function openBotSettings() {
    setHomeSettingsOpen(true);
    if (tablet) {
      setTabletHomeOpen(true);
    } else {
      void homeSheet.present();
    }
  }

  function toggleHome() {
    setHomeSettingsOpen(false);
    if (tablet) {
      setTabletHomeOpen((open) => !open);
    } else {
      void homeSheet.present();
    }
  }

  const isQuotaExhausted =
    quotaExhaustedProp || Boolean(conv.quotaExhausted) || bot?.status === "quota_exhausted";
  // Model readiness applies once the Bot can run; a used-up cloud keeps the quota lock card.
  const modelReadiness = isQuotaExhausted ? undefined : state.modelReadiness;
  const nameCapsule = listed && (
    <BotChatNameCapsule
      bot={listed}
      disabled={!bot}
      readiness={modelReadiness}
      expanded={tablet ? tabletHomeOpen : false}
      onPress={toggleHome}
    />
  );
  // Pinned native bar (IOSBotChat, decision 0126): the narrow stack (with the system back button) or the iPad detail
  // column declares a visible standard bar from the first frame; this page adds the Bot name (also the next page's
  // back title) and the capsule.
  const { barInset } = usePageHeader({
    ...(name !== undefined && { title: name }),
    ...(nameCapsule && { titleView: nameCapsule }),
    ...(bot && {
      right: [
        {
          kind: "menu",
          icon: "ellipsis-horizontal",
          accessibilityLabel: "More",
          actions: [
            {
              title: "Outside conversations",
              icon: "chatbubbles-outline",
              onPress: openOutsideList,
            },
          ],
        },
      ],
    }),
    scrolled,
  });

  if (conv.failure) return <BotChatFailure failure={conv.failure} onRetry={conv.retry} />;

  function handleOpenTerminalFromHome(reference: TerminalReference, title?: string) {
    homeSheet.leave();
    onOpenTerminal(reference, title);
  }

  function handleOpenChangesFromHome(ref: ReviewChangesRef) {
    homeSheet.leave();
    setChanges(ref);
  }

  function handleOpenPreviewFromHome(target: LivePreviewTarget) {
    homeSheet.leave();
    void livePreview.open(target);
  }

  function handleFreshStarted() {
    homeSheet.leave();
    freshNotice.show();
  }

  async function handleDeleteBot() {
    await conv.removeBot();
    setDraft("");
    homeSheet.leave();
    onDeleted?.();
  }

  const home = localTaskHome(conv.localTasks.tasks ?? [], now);
  const taskLinks = () =>
    botHomeTaskLinks(conv.localTasks.cards, home.results, {
      showCards: (taskId) => {
        homeSheet.leave();
        localTaskCards.current?.showTask(taskId);
      },
      openChanges: handleOpenChangesFromHome,
    });
  const localOffline = !isQuotaExhausted && listed?.runtime === "local" && !online;
  const connecting = !isQuotaExhausted && online && readOnly && Boolean(bot);
  const queuedEvents = conv.queuedEvents ?? 0;
  const modelNotReady = modelReadiness !== undefined && modelReadiness.state !== "ready";
  const canSend =
    Boolean(bot) &&
    !readOnly &&
    !isQuotaExhausted &&
    !modelNotReady &&
    !conv.sending &&
    draft.trim().length > 0;
  const showStop = !readOnly && !draft.trim() && (state.activeTurn !== null || conv.stopping);
  const startersDisabled = readOnly || isQuotaExhausted || modelNotReady || conv.sending;
  const isFirstMessage = isBotFirstMessageState({
    items: state.items,
    activeTurn: state.activeTurn,
    hasEarlierMessages: conv.hasEarlierMessages,
  });

  const timelineItems = botTimelineItems(state.items, isFirstMessage, liveTurnId);

  async function handleSelectStarter(starter: string) {
    if (startersDisabled) return;
    setNotice(null);
    voice.clearTranscribedHint();
    try {
      await conv.sendMessage(starter);
    } catch (error: unknown) {
      if (isModelNotReady(error)) {
        setDraft(starter);
        return;
      }
      setNotice("Could not send message. Please check your connection and try again.");
    }
  }

  return (
    <View className="flex-1 flex-row bg-surface-grouped" testID="bot-chat-screen">
      <View className="flex-1">
        {conv.loading && !bot ? (
          <BotChatLoading waitingFor={environmentName} onRetry={conv.retry} />
        ) : (
          <BotChatTimeline
            scroll={{ list, timeline, scrollProps, localTaskCards }}
            conversation={conv}
            view={{
              items: timelineItems,
              notice,
              freshNotice: freshNotice.notice,
              bot,
              now,
              cardsById,
              startersDisabled,
              connectorCards,
            }}
            actions={{
              onSelectStarter: (starter) => void handleSelectStarter(starter),
              onOpenBotSettings: openBotSettings,
              onNotice: setNotice,
              onOpenTerminal,
              onOpenPreview: (target) => void livePreview.open(target),
              onShowLocalTask: (fromEnd) => timeline.scrollToFooter(fromEnd, barInset),
            }}
            active={active}
            place={{ service, computer: environmentName, live: online }}
          />
        )}

        {/* Bottom composer, offline strip, or 100% quota lock card (Decision 0054) */}
        <BotChatComposer
          inputRef={homeSheet.messageInput}
          input={{
            draft,
            onDraftChange: setDraft,
            botName: name,
            editable: online,
            canSend,
            showStop,
            stopping: conv.stopping,
            onSend: () => void handleSend(),
            onStop: () => void handleStop(),
            voice,
            ...micHold,
            stopNotice,
          }}
          environment={{
            quotaExhausted: isQuotaExhausted,
            resetTimeLabel,
            botName: bot?.name,
            onViewPlans,
            onMoveBackToLocal,
            localOffline,
            connecting,
            queuedEvents,
            environmentName,
            onMoveToCloud,
          }}
          model={{
            readiness: modelReadiness,
            botName: bot?.name,
            runtime: bot?.runtime ?? "local",
            onOpenModelSettings: openBotSettings,
            onSignIn: (codingPlan) => codingPlanSignIn.start(codingPlan),
            signingIn: codingPlanSignIn.pending,
          }}
        />
      </View>

      <BotChatOverlays
        home={
          bot
            ? {
                modelSettings,
                connectors: (
                  <ConnectorsRow
                    {...target}
                    bot={bot}
                    computerName={environmentName}
                    online={online}
                  />
                ),
                bot,
                now,
                home,
                unread: unreadTasks(conv.localTasks, readOnly, environmentName),
                openTask: (taskId) => taskLinks().open(taskId),
                tasks: conv.localTasks.tasks,
                taskPlace: {
                  target: conv.localTasks.target,
                  computer: environmentName,
                  offline: readOnly,
                  onTell: homeSheet.write,
                  showInChat: (taskId) => taskLinks().showInChat(taskId),
                },
                documents: state.documents,
                onOpenChanges: handleOpenChangesFromHome,
                ...(!readOnly && { onOpenPreview: handleOpenPreviewFromHome }),
                onSaveDocument: conv.saveDocument,
                freshStart: conv.freshStart,
                onFreshStarted: handleFreshStarted,
                ...botHomeActions(conv, bot),
                onDeleteBot: handleDeleteBot,
                settingsOpen: homeSettingsOpen,
                onSettingsOpenChange: setHomeSettingsOpen,
                tablet,
                tabletOpen: tabletHomeOpen,
                controller: homeSheet.controller,
              }
            : null
        }
        preview={{
          service,
          environmentId,
          grant: livePreview.grant,
          onClose: livePreview.close,
        }}
      />
      {bot && (
        <BotOutsideSheet
          controller={outsideSheet}
          botName={bot.name}
          conversations={state.outsideConversations}
          offline={readOnly}
          now={now}
        />
      )}
      {bot && outsideId && conv.outsideTarget && (
        <BotOutsidePage
          key={outsideId}
          bot={bot}
          target={conv.outsideTarget}
          conversations={state.outsideConversations}
          saved={conv.savedOutside}
          id={outsideId}
          offline={readOnly}
          now={now}
          onBack={() => setOutsideId(undefined)}
        />
      )}
      {connectorCards.sheet}
      {changes && (
        <LocalTaskChangesPage
          target={conv.localTasks.target}
          changes={changes}
          onClose={() => setChanges(undefined)}
        />
      )}
    </View>
  );
}
