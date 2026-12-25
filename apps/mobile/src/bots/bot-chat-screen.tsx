// Full-screen mobile BotConversation (board IOSBotChat page=chat; Decisions 0050, 0051, 0053).
// Features live streaming, collapsed activity expansion with "Correct" on DelegatedAnswers,
// top Bot name capsule opening the two-detent BotHomeSheet (phone) or collapsible right column (iPad),
// "Open terminal" handoff, in-app authenticated Live Preview WebView, and hold-to-dictate voice input (draft only).
import { isModelNotReady } from "@sigo/bots/client";
import {
  botReplyText,
  isBotFirstMessageState,
  type BotDecisionCardView,
  type BotDeliveryProof,
} from "@sigo/bots/contract";
import { botComputerName } from "@sigo/model-access/headless";
import type { TerminalReference } from "@sigo/terminals/contract";
import { useEffect, useRef, useState } from "react";
import { AccessibilityInfo, Text, View, type GestureResponderEvent } from "react-native";

import {
  mergeDictatedDraft,
  useVoiceDictation,
  type VoiceDictationBackend,
} from "../dictation/voice-dictation.ts";
import { usePageHeader } from "../page-header/page-header-slot.tsx";
import { usePageScrolled } from "../page-header/use-page-scrolled.ts";
import { useBotDraft } from "../terminal-drafts.ts";
import { Button, LoadingPanel, useSheet } from "../ui/index.ts";
import type { FlashListRef } from "../ui/infra/flash-list/FlashList.ts";
import { BotChatComposer } from "./bot-chat-composer.tsx";
import { BotChatNameCapsule } from "./bot-chat-name-capsule.tsx";
import { BotChatOverlays } from "./bot-chat-overlays.tsx";
import { useBotChatProofModals } from "./bot-chat-proof-modals.ts";
import { BotChatTimeline, botTimelineItems, type BotTimelineItem } from "./bot-chat-timeline.tsx";
import { BotModelSection, useCodingPlanSignIn } from "./bot-model-section.tsx";
import { useBotConversation } from "./use-bot-conversation.ts";
import { useBotTimelineScroll } from "./use-bot-timeline-scroll.ts";
import { useDiscoveryRefreshOnForeground } from "./use-discovery-refresh.ts";

export interface BotChatScreenProps {
  readonly service: URL;
  readonly environmentId: string;
  readonly environmentName: string;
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
  const homeSheet = useSheet();
  const [tabletHomeOpen, setTabletHomeOpen] = useState(false);
  const [homeSettingsOpen, setHomeSettingsOpen] = useState(false);
  const [draft, setDraft] = useBotDraft({
    serviceOrigin: service.origin,
    environmentId,
    botId,
  });
  const [notice, setNotice] = useState<string | null>(null);
  const [stopNotice, setStopNotice] = useState<string | null>(null);
  const list = useRef<FlashListRef<BotTimelineItem>>(null);
  const timeline = useBotTimelineScroll(list);
  const { scrolled, scrollProps } = usePageScrolled();
  const dragOriginY = useRef<number | null>(null);

  const conv = useBotConversation({
    service,
    environmentId,
    botId,
    active,
    avoidWake: !online || quotaExhaustedProp,
  });
  const voice = useVoiceDictation({
    backend: voiceBackend,
    onTranscript: (transcript) => {
      // Decision 0053: strictly transcribe into draft box; never auto-send.
      setDraft((current) => mergeDictatedDraft(current, transcript));
    },
  });
  const proofs = useBotChatProofModals({ conversation: conv, setNotice });

  const { state } = conv;
  const bot = state.bot;
  const liveTurnId = state.activeTurn?.turnId;
  const { liveConversation } = conv;
  useEffect(() => {
    if (!active) return;
    return liveConversation.store.subscribe((next, previous) => {
      const reply = next.completedReply;
      if (!reply || reply.id === previous.completedReply?.id) return;
      const text = botReplyText(reply.parts);
      if (text) AccessibilityInfo.announceForAccessibility(text);
    });
  }, [active, liveConversation]);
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

  const cardIdsInTimeline = new Set(
    state.items.flatMap((item) => (item.kind === "decision_card" ? [item.cardId] : [])),
  );
  const openableTaskIds = new Set(
    state.decisionCards.flatMap((card) =>
      card.taskId !== undefined && cardIdsInTimeline.has(card.id) ? [card.taskId] : [],
    ),
  );

  function scrollToTask(taskId: string) {
    const matchingCard = state.decisionCards.reduce<
      (typeof state.decisionCards)[number] | undefined
    >((latest, card) => (card.taskId === taskId ? card : latest), undefined);
    if (!matchingCard) return;
    const index = state.items.findIndex(
      (item) => item.kind === "decision_card" && item.cardId === matchingCard.id,
    );
    if (index >= 0) timeline.scrollToItem(index, barInset);
  }

  function handleMicPressIn(event: GestureResponderEvent) {
    dragOriginY.current = event.nativeEvent.pageY;
    void voice.pressIn();
  }

  function handleMicMove(event: GestureResponderEvent) {
    if (dragOriginY.current === null) return;
    voice.moveDragY(event.nativeEvent.pageY - dragOriginY.current);
  }

  function handleMicPressOut() {
    dragOriginY.current = null;
    void voice.release();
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
  const nameCapsule = bot && (
    <BotChatNameCapsule
      bot={bot}
      readiness={modelReadiness}
      expanded={tablet ? tabletHomeOpen : false}
      onPress={toggleHome}
    />
  );
  // Pinned native bar (IOSBotChat, decision 0126): the narrow stack (with the system back button) or the iPad detail
  // column declares a visible standard bar from the first frame; this page adds the Bot name (also the next page's
  // back title) and the capsule.
  const { barInset } = usePageHeader({
    ...(bot && { title: bot.name }),
    ...(nameCapsule && { titleView: nameCapsule }),
    scrolled,
  });

  if (conv.loading && !bot) {
    return <LoadingPanel label="Loading Bot conversation" />;
  }

  if (conv.failure) {
    return (
      <View className="flex-1 items-center justify-center gap-3 bg-surface-grouped p-6">
        <Text accessibilityRole="header" className="text-center text-title font-semibold text-fg">
          {conv.failure.title}
        </Text>
        <Text className="text-center text-body text-fg-muted">{conv.failure.description}</Text>
        {conv.failure.retryable && (
          <Button size="small" variant="secondary" onPress={conv.retry}>
            Try again
          </Button>
        )}
      </View>
    );
  }

  function handleSelectTaskFromHome(task: { readonly id: string }) {
    if (!tablet) homeSheet.cancel();
    scrollToTask(task.id);
  }

  function handleOpenTerminalFromHome(reference: TerminalReference, title?: string) {
    if (!tablet) homeSheet.cancel();
    onOpenTerminal(reference, title);
  }

  function handleOpenProofFromHome(proof: BotDeliveryProof) {
    if (!tablet) homeSheet.cancel();
    void proofs.openFileDiff(proof.id);
  }

  function handleUpdateAutonomy(
    autonomyLevel: Parameters<typeof conv.updatePolicy>[0]["autonomyLevel"],
  ) {
    return conv.updatePolicy({ autonomyLevel });
  }

  function handleToggleGuardrail(ruleId: string, enabled: boolean) {
    if (!bot) return Promise.resolve();
    return conv.updatePolicy({
      guardrails: bot.guardrails.map((rule) => (rule.id === ruleId ? { ...rule, enabled } : rule)),
    });
  }

  function handleTogglePause() {
    if (!bot) return Promise.resolve();
    return conv.updateBotAction(bot.status === "paused" ? "resume" : "pause");
  }

  async function handleDeleteBot() {
    await conv.removeBot();
    setDraft("");
    if (!tablet) homeSheet.cancel();
    onDeleted?.();
  }

  const readOnly = !online || conv.readOnlySource === "snapshot";
  const localOffline = !isQuotaExhausted && bot?.runtime === "local" && !online;
  const connecting = !isQuotaExhausted && online && readOnly;
  const queuedEvents = conv.queuedEvents ?? 0;
  const modelNotReady = modelReadiness !== undefined && modelReadiness.state !== "ready";
  const canSend =
    !readOnly && !isQuotaExhausted && !modelNotReady && !conv.sending && draft.trim().length > 0;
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
        {/* Conversation timeline */}
        <BotChatTimeline
          scroll={{ list, timeline, scrollProps }}
          conversation={conv}
          view={{ items: timelineItems, notice, bot, now, cardsById, startersDisabled }}
          actions={{
            onSelectStarter: (starter) => void handleSelectStarter(starter),
            onOpenBotSettings: openBotSettings,
            onNotice: setNotice,
            onOpenTerminal,
            onOpenPreview: (proofId, wake) => void proofs.openPreview(proofId, wake),
            onOpenFileDiff: (proofId, filePath) => void proofs.openFileDiff(proofId, filePath),
            onOpenMedia: proofs.openMedia,
          }}
          active={active}
        />

        {/* Bottom composer, offline strip, or 100% quota lock card (Decision 0054) */}
        <BotChatComposer
          input={{
            draft,
            onDraftChange: setDraft,
            botName: bot?.name,
            readOnly,
            canSend,
            showStop,
            stopping: conv.stopping,
            onSend: () => void handleSend(),
            onStop: () => void handleStop(),
            voice,
            onMicPressIn: handleMicPressIn,
            onMicMove: handleMicMove,
            onMicPressOut: handleMicPressOut,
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
                bot,
                tasks: state.tasks,
                openableTaskIds,
                documents: state.documents,
                proofs: state.proofs,
                onSelectTask: handleSelectTaskFromHome,
                onOpenProof: handleOpenProofFromHome,
                onSaveDocument: conv.saveDocument,
                onUpdateAutonomy: handleUpdateAutonomy,
                onToggleGuardrail: handleToggleGuardrail,
                onTogglePause: handleTogglePause,
                onDeleteBot: handleDeleteBot,
                settingsOpen: homeSettingsOpen,
                onSettingsOpenChange: setHomeSettingsOpen,
                tablet,
                tabletOpen: tabletHomeOpen,
                controller: homeSheet,
              }
            : null
        }
        proofs={{
          service,
          environmentId,
          activePreview: proofs.activePreview,
          onClosePreview: proofs.closePreview,
          diff: proofs.diffState,
          onCloseDiff: proofs.closeDiff,
          media: proofs.mediaState,
          onCloseMedia: proofs.closeMedia,
        }}
      />
    </View>
  );
}
