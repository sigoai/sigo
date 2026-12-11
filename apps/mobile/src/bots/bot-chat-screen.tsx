// Full-screen mobile BotConversation (board IOSBotChat page=chat; Decisions 0050, 0051, 0053).
// Features live streaming, collapsed activity expansion with "Correct" on DelegatedAnswers,
// top Bot name capsule opening the two-detent BotHomeSheet (phone) or collapsible right column (iPad),
// "Open terminal" handoff, in-app authenticated Live Preview WebView, and hold-to-dictate voice input (draft only).
import type { BotConversationStore } from "@sigo/bots/client";
import {
  BOT_CONVERSATION_STARTERS,
  DEFAULT_GUARDRAILS_SUMMARY,
  formatBotRelativeTime,
  formatWorkedDuration,
  isBotFirstMessageState,
  type BotActivityEntry,
  type BotConversationItem,
  type BotDecisionCardView,
  type BotDeliveryProof,
  type BotProofMedia,
  type GetProofDiffResponse,
  BOT_MODEL_NOT_READY_STATUS,
  botReplyText,
} from "@sigo/bots/contract";
import { useBotLiveActivity } from "@sigo/bots/headless";
import { botComputerName } from "@sigo/model-access/headless";
import type { TerminalReference } from "@sigo/terminals/contract";
import { useEffect, useRef, useState } from "react";
import {
  AccessibilityInfo,
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  type GestureResponderEvent,
} from "react-native";

import { EnvironmentError } from "../environment-api.ts";
import { mobileDeviceLabel } from "../environment/device-label.ts";
import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import { useBotDraft } from "../terminal-drafts.ts";
import {
  BotAvatar,
  BotDecisionCard,
  Button,
  Callout,
  GlassIconButton,
  Icon,
  LoadingPanel,
  SkeletonBlocks,
  useSheet,
} from "../ui/index.ts";
import { FlashList, type FlashListRef } from "../ui/infra/flash-list/FlashList.ts";
import { BotMarkdown } from "../ui/patterns/chat-thread/ChatMarkdown.tsx";
import { BotHomeContent, BotHomeSheet } from "./bot-home-sheet.tsx";
import { BotLiveReply } from "./bot-live-reply.tsx";
import { BotModelFixCard, BotReadinessStatus } from "./bot-model-fix-card.tsx";
import { BotModelSection, useCodingPlanSignIn } from "./bot-model-section.tsx";
import {
  LivePreviewModal,
  ProofDiffModal,
  ProofMediaModal,
  type ActiveLivePreviewGrant,
} from "./live-preview-sheet.tsx";
import { useBotConversation } from "./use-bot-conversation.ts";
import { useBotTimelineScroll } from "./use-bot-timeline-scroll.ts";
import { useDiscoveryRefreshOnForeground } from "./use-discovery-refresh.ts";
import {
  formatRecordingElapsed,
  mergeDictatedDraft,
  useVoiceDictation,
  type VoiceDictationBackend,
} from "./voice-dictation.ts";

const WAVE_BARS = [
  { id: "w0", height: 8 },
  { id: "w1", height: 14 },
  { id: "w2", height: 22 },
  { id: "w3", height: 12 },
  { id: "w4", height: 26 },
  { id: "w5", height: 18 },
  { id: "w6", height: 10 },
  { id: "w7", height: 20 },
  { id: "w8", height: 28 },
  { id: "w9", height: 16 },
  { id: "w10", height: 9 },
  { id: "w11", height: 24 },
  { id: "w12", height: 14 },
  { id: "w13", height: 20 },
] as const;

function formatActivityEntryLabel(entry: BotActivityEntry): string {
  if (entry.kind === "delegated_answer") {
    return `Answered #${entry.taskNumber}: ${entry.answer}`;
  }
  return entry.summary;
}

function formatActivityEntryDetail(entry: BotActivityEntry): string | undefined {
  if (entry.kind === "delegated_answer") {
    return entry.corrected
      ? `Corrected: ${entry.correctionText ?? ""}`
      : `Question: ${entry.question}`;
  }
  if (entry.kind === "memory_receipt") {
    return entry.addedLine;
  }
  return undefined;
}

interface ActivityCorrection {
  readonly onCorrectDelegated: (delegatedAnswerId: string, correction: string) => Promise<void>;
}

function BotLiveActivity({
  conversation,
  turnId,
  onCorrectDelegated,
}: ActivityCorrection & {
  readonly conversation: BotConversationStore;
  readonly turnId: string;
}) {
  const { visible, label, entries } = useBotLiveActivity(conversation, turnId);
  return visible ? (
    <ActivitySummaryBlock
      id={turnId}
      label={label}
      entries={entries}
      live
      onCorrectDelegated={onCorrectDelegated}
    />
  ) : null;
}

function ActivitySummaryBlock({
  id,
  label,
  entries,
  live = false,
  onCorrectDelegated,
}: ActivityCorrection & {
  readonly id: string;
  readonly label: string;
  readonly entries: readonly BotActivityEntry[];
  readonly live?: boolean;
}) {
  const colors = useThemeColors();
  const [expanded, setExpanded] = useState(false);
  const [correctingId, setCorrectingId] = useState<string | null>(null);
  const [correctionDraft, setCorrectionDraft] = useState("");
  const [saving, setSaving] = useState(false);

  async function submitCorrection(delegatedAnswerId: string) {
    const trimmed = correctionDraft.trim();
    if (!trimmed || saving) return;
    setSaving(true);
    try {
      await onCorrectDelegated(delegatedAnswerId, trimmed);
      setCorrectingId(null);
      setCorrectionDraft("");
    } finally {
      setSaving(false);
    }
  }

  return (
    <View testID={`bot-activity-${id}`} className="gap-2">
      <Pressable
        testID={`bot-activity-toggle-${id}`}
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ expanded }}
        onPress={() => setExpanded((current) => !current)}
        className="min-h-[32px] flex-row items-center gap-1.5 self-start"
      >
        {live ? (
          <SkeletonBlocks>
            <View className="size-1.5 rounded-full bg-fg-muted" />
          </SkeletonBlocks>
        ) : (
          <Icon accessible={false} name="time-outline" size={14} color={colors.fgSubtle} />
        )}
        <Text className="text-body text-fg-subtle">{label}</Text>
        <Icon
          accessible={false}
          name={expanded ? "chevron-down" : "chevron-forward"}
          size={12}
          color={colors.fgSubtle}
        />
      </Pressable>

      {expanded && entries.length > 0 && (
        <View
          testID={`bot-activity-entries-${id}`}
          className="gap-2 rounded-card border border-line-hair bg-surface-card p-3"
        >
          {entries.map((entry: BotActivityEntry) => {
            const detail = formatActivityEntryDetail(entry);
            return (
              <View key={entry.id} className="gap-1">
                <View className="flex-row items-start justify-between gap-2">
                  <Text className="flex-1 text-label text-fg-muted">
                    {formatActivityEntryLabel(entry)}
                  </Text>
                  {entry.kind === "delegated_answer" && (
                    <Pressable
                      testID={`bot-delegated-correct-${entry.delegatedAnswerId}`}
                      accessibilityRole="button"
                      onPress={() =>
                        setCorrectingId((current) =>
                          current === entry.delegatedAnswerId ? null : entry.delegatedAnswerId,
                        )
                      }
                    >
                      <Text className="text-label font-medium text-accent">Correct</Text>
                    </Pressable>
                  )}
                </View>
                {detail !== undefined && (
                  <Text className="text-caption text-fg-subtle">{detail}</Text>
                )}
                {entry.kind === "delegated_answer" && correctingId === entry.delegatedAnswerId && (
                  <View className="mt-1 gap-2 rounded-xl bg-surface-card-dim p-2.5">
                    <TextInput
                      testID={`bot-delegated-input-${entry.delegatedAnswerId}`}
                      value={correctionDraft}
                      onChangeText={setCorrectionDraft}
                      placeholder="Send the right answer to the Bot…"
                      placeholderTextColor={colors.fgSubtle}
                      className="min-h-[36px] rounded-lg bg-surface-card px-2.5 py-1.5 text-body text-fg"
                    />
                    <View className="flex-row justify-end gap-2">
                      <Button size="small" variant="ghost" onPress={() => setCorrectingId(null)}>
                        Cancel
                      </Button>
                      <Button
                        size="small"
                        variant="primary"
                        disabled={saving || correctionDraft.trim().length === 0}
                        testID={`bot-delegated-submit-${entry.delegatedAnswerId}`}
                        onPress={() => void submitCorrection(entry.delegatedAnswerId)}
                      >
                        Send correction
                      </Button>
                    </View>
                  </View>
                )}
              </View>
            );
          })}
        </View>
      )}
    </View>
  );
}

type BotTimelineItem =
  | BotConversationItem
  | { readonly kind: "starters"; readonly id: string }
  | { readonly kind: "live_reply"; readonly id: string; readonly turnId: string };

const STARTER_ITEM: BotTimelineItem = { kind: "starters", id: "starters" };

function BotTimelineGap() {
  return <View className="h-3" />;
}

interface BotChatScreenProps {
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
  readonly backLabel?: string | undefined;
  readonly onBack?: (() => void) | undefined;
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
  backLabel = "Back to Bots",
  onBack,
  onOpenTerminal,
  onDeleted,
  onViewPlans,
  onMoveBackToLocal,
  onMoveToCloud,
  voiceBackend,
}: BotChatScreenProps) {
  const colors = useThemeColors();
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
  const [activePreview, setActivePreview] = useState<ActiveLivePreviewGrant | undefined>(undefined);
  const [diffState, setDiffState] = useState<{
    readonly visible: boolean;
    readonly loading: boolean;
    readonly data?: GetProofDiffResponse | undefined;
    readonly initialFilePath?: string | undefined;
    readonly error?: string | undefined;
  }>({ visible: false, loading: false });
  const [mediaState, setMediaState] = useState<
    | {
        readonly title: string;
        readonly media: readonly BotProofMedia[];
        readonly initialMediaId?: string | undefined;
      }
    | undefined
  >(undefined);

  const list = useRef<FlashListRef<BotTimelineItem>>(null);
  const timeline = useBotTimelineScroll(list);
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

  const { state } = conv;
  const bot = state.bot;
  const liveTurnId = state.activeTurn?.turnId;
  const previousTurnId = useRef<string | undefined>(undefined);
  useEffect(() => {
    const previous = previousTurnId.current;
    if (previous && previous !== liveTurnId) {
      const settled = state.items.find(
        (item) => item.kind === "assistant_message" && item.turnId === previous,
      );
      if (settled?.kind === "assistant_message") {
        const text = botReplyText(settled.parts);
        if (text && active) AccessibilityInfo.announceForAccessibility(text);
      }
    }
    previousTurnId.current = liveTurnId;
  }, [active, liveTurnId, state.items]);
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
      if (error instanceof Error) setStopNotice(error.message);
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
      if (error instanceof EnvironmentError && error.status === BOT_MODEL_NOT_READY_STATUS) return;
      setNotice("Could not send message. Please check your connection and try again.");
    }
  }

  async function handleOpenPreview(proofId: string, wake: boolean) {
    setNotice(null);
    const res = await conv.openPreview(proofId, wake);
    if (res.ok) {
      setActivePreview(res);
    } else {
      setNotice(res.note ?? "Live preview is not ready.");
    }
  }

  async function handleOpenFileDiff(proofId: string, filePath?: string) {
    setDiffState({
      visible: true,
      loading: true,
      ...(filePath !== undefined && { initialFilePath: filePath }),
    });
    try {
      const data = await conv.fetchDiff(proofId, filePath);
      setDiffState({
        visible: true,
        loading: false,
        data,
        ...(filePath !== undefined && { initialFilePath: filePath }),
      });
    } catch {
      setDiffState({
        visible: true,
        loading: false,
        error: "Could not load diff. Please try again.",
      });
    }
  }

  function scrollToTask(taskId: string) {
    const matchingCard = state.decisionCards.reduce<
      (typeof state.decisionCards)[number] | undefined
    >((latest, card) => (card.taskId === taskId ? card : latest), undefined);
    if (!matchingCard) return;
    const index = state.items.findIndex(
      (item) => item.kind === "decision_card" && item.cardId === matchingCard.id,
    );
    if (index >= 0) timeline.scrollToItem(index);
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

  if (conv.loading && !bot) {
    return <LoadingPanel label="Loading Bot conversation" />;
  }

  if (state.deleted) {
    return (
      <View className="flex-1 items-center justify-center gap-3 bg-surface-grouped p-6">
        <Text className="text-title font-semibold text-fg">This Bot was deleted</Text>
        {onBack && (
          <Button variant="secondary" onPress={onBack}>
            {backLabel}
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
    void handleOpenFileDiff(proof.id);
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

  const isQuotaExhausted =
    quotaExhaustedProp || Boolean(conv.quotaExhausted) || bot?.status === "quota_exhausted";
  const readOnly = !online || conv.readOnlySource === "snapshot";
  const localOffline = !isQuotaExhausted && bot?.runtime === "local" && readOnly;
  const queuedEvents = conv.queuedEvents ?? 0;
  // Model readiness applies once the Bot can run; a used-up cloud keeps the quota lock card.
  const modelReadiness = isQuotaExhausted ? undefined : state.modelReadiness;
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

  const timelineItems: readonly BotTimelineItem[] = isFirstMessage
    ? [...state.items, STARTER_ITEM]
    : liveTurnId &&
        !state.items.some((item) => item.kind === "assistant_message" && item.turnId === liveTurnId)
      ? [...state.items, { kind: "live_reply", id: `live:${liveTurnId}`, turnId: liveTurnId }]
      : state.items;

  async function handleSelectStarter(starter: string) {
    if (startersDisabled) return;
    setNotice(null);
    voice.clearTranscribedHint();
    try {
      await conv.sendMessage(starter);
    } catch (error: unknown) {
      if (error instanceof EnvironmentError && error.status === BOT_MODEL_NOT_READY_STATUS) {
        setDraft(starter);
        return;
      }
      setNotice("Could not send message. Please check your connection and try again.");
    }
  }

  return (
    <View className="flex-1 flex-row bg-surface-grouped" testID="bot-chat-screen">
      <View className="flex-1">
        {/* Top bar: Back button + centered Bot name capsule */}
        <View className="flex-row items-center gap-2 px-4 py-2.5">
          {!tablet && onBack ? (
            <GlassIconButton
              name="chevron-back"
              accessibilityLabel={backLabel}
              testID="bot-chat-back"
              onPress={onBack}
            />
          ) : (
            <View className="w-[44px]" />
          )}

          <View className="flex-1 items-center">
            {bot && (
              <Pressable
                testID="bot-chat-name-capsule"
                accessibilityRole="button"
                accessibilityLabel={`${bot.name} home`}
                accessibilityState={{ expanded: tablet ? tabletHomeOpen : false }}
                onPress={toggleHome}
                style={[
                  styles.nameCapsule,
                  {
                    backgroundColor: colors.surfaceGlass ?? colors.surfaceCard,
                    borderColor: colors.lineGlass ?? colors.lineHair,
                  },
                ]}
              >
                <BotAvatar seed={bot.avatar.seed} tone={bot.avatar.tone} size="sm" />
                <Text numberOfLines={1} className="text-body font-semibold text-fg">
                  {bot.name}
                </Text>
                {modelReadiness && <BotReadinessStatus readiness={modelReadiness} />}
                <Icon accessible={false} name="chevron-down" size={12} color={colors.fgSubtle} />
              </Pressable>
            )}
          </View>

          <View className="w-[44px]" />
        </View>

        {/* Conversation timeline */}
        <FlashList
          ref={list}
          data={timelineItems}
          keyExtractor={(item) => item.id}
          getItemType={(item) => item.kind}
          maintainVisibleContentPosition={timeline.maintainVisibleContentPosition}
          onScroll={timeline.onScroll}
          onScrollBeginDrag={timeline.onUserScrollBegin}
          onScrollEndDrag={timeline.onUserScrollEnd}
          onMomentumScrollBegin={timeline.onUserScrollBegin}
          onMomentumScrollEnd={timeline.onUserScrollEnd}
          onContentSizeChange={timeline.onContentSizeChange}
          scrollEventThrottle={16}
          keyboardShouldPersistTaps="handled"
          contentContainerClassName="px-4 pb-6 pt-2"
          testID="bot-chat-timeline"
          ItemSeparatorComponent={BotTimelineGap}
          ListHeaderComponent={
            <View className="gap-3">
              {conv.error !== null && (
                <Callout tone="warning" testID="bot-chat-stream-error">
                  {conv.error}
                </Callout>
              )}
              {notice !== null && (
                <Callout tone="warning" alert testID="bot-chat-notice">
                  {notice}
                </Callout>
              )}

              {conv.hasEarlierMessages && conv.loadEarlierMessages && (
                <View className="items-center pb-1">
                  <Button
                    size="small"
                    variant="secondary"
                    testID="bot-load-earlier"
                    disabled={Boolean(conv.loadingEarlier)}
                    onPress={() => void conv.loadEarlierMessages?.()}
                  >
                    {conv.loadingEarlier ? "Loading earlier messages…" : "Load earlier messages"}
                  </Button>
                </View>
              )}
            </View>
          }
          renderItem={({ item }) => {
            if (item.kind === "starters") {
              return (
                <View className="gap-3">
                  <View
                    testID="bot-first-message-starters"
                    accessibilityLabel="Starters"
                    className="items-start gap-2"
                  >
                    {BOT_CONVERSATION_STARTERS.map((starter, index) => (
                      <Pressable
                        key={starter}
                        testID={`bot-starter-${index}`}
                        accessibilityRole="button"
                        accessibilityState={{ disabled: startersDisabled }}
                        disabled={startersDisabled}
                        onPress={() => void handleSelectStarter(starter)}
                        style={[
                          styles.starterPill,
                          {
                            backgroundColor: colors.fillRegular,
                            opacity: startersDisabled ? 0.5 : 1,
                          },
                        ]}
                      >
                        <Text className="text-body text-fg">{starter}</Text>
                      </Pressable>
                    ))}
                  </View>

                  <View
                    testID="bot-first-message-guardrails"
                    className="flex-row items-center gap-1.5"
                  >
                    <Icon
                      accessible={false}
                      name="shield-outline"
                      size={13}
                      color={colors.fgMuted}
                    />
                    <Text className="flex-1 text-label text-fg-muted">
                      {DEFAULT_GUARDRAILS_SUMMARY}
                    </Text>
                    <Pressable
                      testID="bot-guardrails-view-button"
                      accessibilityRole="button"
                      onPress={openBotSettings}
                      hitSlop={8}
                    >
                      <Text className="text-label font-medium text-accent">View</Text>
                    </Pressable>
                  </View>
                </View>
              );
            }
            if (item.kind === "live_reply") {
              return (
                <View key={item.turnId} className="gap-3">
                  <BotLiveActivity
                    turnId={item.turnId}
                    conversation={conv.liveConversation}
                    onCorrectDelegated={conv.correctDelegated}
                  />
                  <BotLiveReply
                    turnId={item.turnId}
                    conversation={conv.liveConversation}
                    active={active}
                  />
                </View>
              );
            }
            if (item.kind === "user_message") {
              return (
                <View
                  testID={`bot-msg-user-${item.seq}`}
                  className="max-w-[82%] self-end rounded-[20px] bg-accent px-3.5 py-2.5"
                >
                  <Text className="text-body text-fg-on-accent">{item.text}</Text>
                </View>
              );
            }
            if (item.kind === "assistant_message") {
              return (
                <View testID={`bot-msg-assistant-${item.seq}`} className="gap-1">
                  {item.parts.map(
                    (part) =>
                      part.kind === "text" &&
                      part.text && <BotMarkdown key={part.id} text={part.text} />,
                  )}
                </View>
              );
            }
            if (item.kind === "activity_summary") {
              return (
                <ActivitySummaryBlock
                  key={item.id}
                  id={item.id}
                  label={formatWorkedDuration(item.durationMs)}
                  entries={item.entries}
                  onCorrectDelegated={conv.correctDelegated}
                />
              );
            }
            if (item.kind === "decision_card") {
              const card = cardsById.get(item.cardId);
              if (!card) return null;
              const terminalRef: TerminalReference | undefined =
                card.kind === "guardrail" ||
                card.kind === "delivery" ||
                card.kind === "error" ||
                card.kind === "question"
                  ? card.payload.terminalRef
                  : undefined;
              return (
                <View>
                  <BotDecisionCard
                    key={card.id}
                    card={card}
                    currentDeviceLabel={mobileDeviceLabel().name}
                    timeLabel={formatBotRelativeTime(card.createdAt, now)}
                    pending={conv.answeringCardId === card.id}
                    previewBusy={conv.previewBusy}
                    onAnswer={(answer) => {
                      void conv.answerCard(card.id, card.version, answer).then((res) => {
                        if (!res.ok) {
                          setNotice(
                            res.reason === "expired"
                              ? "This request has expired."
                              : "Already handled on another device.",
                          );
                        }
                      });
                    }}
                    onReply={(text) => void conv.replyCard(card.id, text)}
                    {...(bot && { botName: bot.name })}
                    onOpenModelSettings={openBotSettings}
                    {...(terminalRef && {
                      onOpenTerminal: () => onOpenTerminal(terminalRef, card.payload.title),
                    })}
                    {...(card.kind === "delivery" &&
                      card.payload.proofId && {
                        onOpenPreview: () => void handleOpenPreview(card.payload.proofId!, false),
                        onWakePreview: () => void handleOpenPreview(card.payload.proofId!, true),
                        onOpenFileDiff: (filePath) =>
                          void handleOpenFileDiff(card.payload.proofId!, filePath),
                      })}
                    {...(card.kind === "delivery" &&
                      card.payload.media &&
                      card.payload.media.length > 0 && {
                        onOpenMedia: (mediaId) => {
                          if (card.kind === "delivery" && card.payload.media) {
                            setMediaState({
                              title: card.payload.title,
                              media: card.payload.media,
                              initialMediaId: mediaId,
                            });
                          }
                        },
                      })}
                  />
                </View>
              );
            }
            if (item.code === "stopped") {
              return (
                <Text testID="bot-turn-stopped" className="text-caption text-fg-subtle">
                  {item.text}
                </Text>
              );
            }
            return (
              <View
                accessibilityLabel={item.code === "created" ? "New" : "Notice"}
                className="flex-row items-center gap-2.5"
              >
                <View style={[styles.separatorLine, { backgroundColor: colors.lineHair }]} />
                <Text className="text-center text-caption text-fg-subtle">{item.text}</Text>
                <View style={[styles.separatorLine, { backgroundColor: colors.lineHair }]} />
              </View>
            );
          }}
        />
        {!timeline.atLatest && (
          <View className="items-center">
            <Button
              size="small"
              variant="secondary"
              testID="bot-jump-to-latest"
              onPress={timeline.jumpToLatest}
            >
              Jump to latest
            </Button>
          </View>
        )}

        {/* Bottom composer, offline strip, or 100% quota lock card (Decision 0054) */}
        <View className="gap-1.5 px-3 pb-4 pt-2" testID="bot-chat-composer">
          {stopNotice !== null && (
            <Callout tone="warning" alert testID="bot-chat-stop-notice">
              {stopNotice}
            </Callout>
          )}
          {isQuotaExhausted ? (
            <View
              testID="bot-chat-quota-lock-card"
              className="gap-3 rounded-card border border-line-hair bg-surface-card p-4"
            >
              <View className="gap-1">
                <Text className="text-body font-semibold text-fg">
                  {`Today's cloud computer time is used up; ${bot?.name ?? "Bot"} paused`}
                </Text>
                <Text className="text-label text-fg-muted">
                  {`New events are queued${resetTimeLabel ? ` and resume at ${resetTimeLabel}` : " and resume tomorrow"}. History, tasks, delivery evidence and terminals stay viewable.`}
                </Text>
              </View>
              <View className="flex-row justify-end gap-2">
                <Button
                  size="small"
                  variant="secondary"
                  testID="bot-chat-view-plans"
                  onPress={() => onViewPlans?.()}
                >
                  View plans
                </Button>
                <Button
                  size="small"
                  variant="primary"
                  testID="bot-chat-move-local"
                  onPress={() => onMoveBackToLocal?.()}
                >
                  Move back to local
                </Button>
              </View>
            </View>
          ) : (
            <>
              {localOffline && (
                <View testID="bot-chat-offline-strip" className="gap-2">
                  <Callout tone="warning">
                    {queuedEvents > 0
                      ? `${environmentName} offline · ${queuedEvents} ${queuedEvents === 1 ? "event" : "events"} queued; resumes when back online.`
                      : `${environmentName} offline · resumes when back online.`}
                  </Callout>
                  {onMoveToCloud && (
                    <View className="items-end">
                      <Button
                        size="small"
                        variant="secondary"
                        testID="bot-chat-move-cloud"
                        onPress={onMoveToCloud}
                      >
                        Move to cloud environment
                      </Button>
                    </View>
                  )}
                </View>
              )}

              {bot && modelReadiness && (
                <BotModelFixCard
                  botName={bot.name}
                  runtime={bot.runtime}
                  readiness={modelReadiness}
                  onOpenModelSettings={openBotSettings}
                  onSignIn={(codingPlan) => codingPlanSignIn.start(codingPlan)}
                  signingIn={codingPlanSignIn.pending}
                />
              )}

              {voice.notice !== null && (
                <Text testID="bot-voice-notice" className="px-2 text-caption text-fg-subtle">
                  {voice.notice}
                </Text>
              )}

              {voice.phase === "transcribed" && (
                <Text
                  testID="bot-voice-transcribed-hint"
                  className="px-2 text-caption text-fg-subtle"
                >
                  Dictation result is in the input; review before sending
                </Text>
              )}

              <View className="flex-row items-end gap-2">
                {voice.phase === "recording" ? (
                  <View
                    testID="bot-voice-waveform"
                    accessibilityLiveRegion="polite"
                    style={[
                      styles.recordingBar,
                      { backgroundColor: colors.surfaceCard, borderColor: colors.accent },
                    ]}
                  >
                    <View className="flex-row items-center gap-[3px]">
                      {WAVE_BARS.map((bar) => (
                        <View
                          key={bar.id}
                          style={[
                            styles.waveBar,
                            {
                              height: bar.height,
                              backgroundColor: voice.canceling ? colors.danger : colors.accent,
                            },
                          ]}
                        />
                      ))}
                    </View>
                    <View className="flex-1" />
                    <Text className="text-body text-fg-muted">
                      {formatRecordingElapsed(voice.elapsedSeconds)}
                    </Text>
                  </View>
                ) : (
                  <View
                    style={[styles.inputPill, { backgroundColor: colors.surfaceCard }]}
                    className="flex-1 flex-row items-end"
                  >
                    <TextInput
                      testID="bot-chat-input"
                      accessibilityLabel={bot ? `Message ${bot.name}` : "Message Bot"}
                      value={draft}
                      onChangeText={(text) => {
                        setDraft(text);
                        if (text.length === 0) voice.clearTranscribedHint();
                      }}
                      placeholder={bot ? `Message ${bot.name}` : "Message Bot"}
                      placeholderTextColor={colors.fgSubtle}
                      editable={!readOnly}
                      multiline
                      className="max-h-[120px] min-h-[44px] flex-1 px-4 py-2.5 text-title text-fg"
                    />
                  </View>
                )}

                {voice.phase !== "recording" &&
                  (showStop ? (
                    <Pressable
                      testID="bot-chat-stop"
                      accessibilityRole="button"
                      accessibilityLabel={conv.stopping ? "Stopping" : "Stop"}
                      accessibilityState={{ disabled: conv.stopping, busy: conv.stopping }}
                      disabled={conv.stopping}
                      onPress={() => void handleStop()}
                      className="h-[48px] w-[48px] shrink-0 items-center justify-center rounded-full bg-fill-regular active:opacity-60"
                    >
                      {conv.stopping ? (
                        <ActivityIndicator color={colors.fg} />
                      ) : (
                        <Icon accessible={false} name="stop" size={16} color={colors.fg} />
                      )}
                    </Pressable>
                  ) : (
                    draft.trim().length > 0 && (
                      <Pressable
                        testID="bot-chat-send"
                        accessibilityRole="button"
                        accessibilityLabel="Send"
                        accessibilityState={{ disabled: !canSend }}
                        disabled={!canSend}
                        onPress={() => void handleSend()}
                        style={[
                          styles.roundButton,
                          { backgroundColor: canSend ? colors.accent : colors.fillStrong },
                        ]}
                      >
                        <Icon
                          accessible={false}
                          name="arrow-up"
                          size={18}
                          color={canSend ? colors.fgOnAccent : colors.fgDisabled}
                        />
                      </Pressable>
                    )
                  ))}

                <Pressable
                  testID="bot-chat-mic"
                  accessibilityRole="button"
                  accessibilityLabel="Hold to talk"
                  accessibilityState={{ busy: voice.phase === "recording" }}
                  disabled={localOffline}
                  onPressIn={handleMicPressIn}
                  onPressOut={handleMicPressOut}
                  onResponderMove={handleMicMove}
                  style={[
                    styles.roundButton,
                    {
                      backgroundColor:
                        voice.phase === "recording" ? colors.accent : colors.surfaceCard,
                    },
                  ]}
                >
                  <Icon
                    accessible={false}
                    name={voice.phase === "recording" ? "mic" : "mic-outline"}
                    size={20}
                    color={voice.phase === "recording" ? colors.fgOnAccent : colors.fg}
                  />
                </Pressable>
              </View>

              {voice.phase === "recording" && (
                <Text
                  testID="bot-voice-recording-hint"
                  className="text-center text-caption text-fg-subtle"
                >
                  {voice.canceling
                    ? "Release to cancel dictation"
                    : "Release to transcribe; not sent automatically · swipe up to cancel"}
                </Text>
              )}
            </>
          )}
        </View>
      </View>

      {/* iPad collapsible right-hand Bot home column (Decisions 0051 & 0053) */}
      {tablet && tabletHomeOpen && bot && (
        <View
          testID="ipad-bot-home-column"
          style={[
            styles.tabletHomeColumn,
            {
              borderLeftColor: colors.lineHair,
              backgroundColor: colors.surfaceSidebar ?? colors.surfaceCanvas,
            },
          ]}
        >
          <BotHomeContent
            modelSettings={modelSettings}
            bot={bot}
            tasks={state.tasks}
            documents={state.documents}
            proofs={state.proofs}
            onSelectTask={handleSelectTaskFromHome}
            onOpenProof={handleOpenProofFromHome}
            onSaveDocument={conv.saveDocument}
            onUpdateAutonomy={handleUpdateAutonomy}
            onToggleGuardrail={handleToggleGuardrail}
            onTogglePause={handleTogglePause}
            onDeleteBot={handleDeleteBot}
            settingsOpen={homeSettingsOpen}
            onSettingsOpenChange={setHomeSettingsOpen}
          />
        </View>
      )}

      {/* Phone two-detent Bot home sheet */}
      {!tablet && bot && (
        <BotHomeSheet
          modelSettings={modelSettings}
          controller={homeSheet}
          bot={bot}
          tasks={state.tasks}
          documents={state.documents}
          proofs={state.proofs}
          onSelectTask={handleSelectTaskFromHome}
          onOpenProof={handleOpenProofFromHome}
          onSaveDocument={conv.saveDocument}
          onUpdateAutonomy={handleUpdateAutonomy}
          onToggleGuardrail={handleToggleGuardrail}
          onTogglePause={handleTogglePause}
          onDeleteBot={handleDeleteBot}
          settingsOpen={homeSettingsOpen}
          onSettingsOpenChange={setHomeSettingsOpen}
        />
      )}

      <LivePreviewModal
        service={service}
        environmentId={environmentId}
        grant={activePreview}
        onClose={() => setActivePreview(undefined)}
      />
      <ProofDiffModal
        visible={diffState.visible}
        loading={diffState.loading}
        data={diffState.data}
        initialFilePath={diffState.initialFilePath}
        error={diffState.error}
        onClose={() => setDiffState({ visible: false, loading: false })}
      />
      <ProofMediaModal
        visible={mediaState !== undefined}
        title={mediaState?.title ?? ""}
        media={mediaState?.media ?? []}
        initialMediaId={mediaState?.initialMediaId}
        onClose={() => setMediaState(undefined)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  nameCapsule: {
    height: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingLeft: 10,
    paddingRight: 14,
    borderRadius: 22,
    borderWidth: StyleSheet.hairlineWidth,
  },
  inputPill: {
    minHeight: 44,
    borderRadius: 22,
  },
  recordingBar: {
    flex: 1,
    height: 44,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 16,
    borderRadius: 22,
    borderWidth: 2,
  },
  waveBar: {
    width: 3,
    borderRadius: 2,
  },
  roundButton: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  tabletHomeColumn: {
    width: 320,
    borderLeftWidth: StyleSheet.hairlineWidth,
  },
  separatorLine: {
    flex: 1,
    height: StyleSheet.hairlineWidth,
  },
  starterPill: {
    minHeight: 36,
    justifyContent: "center",
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 18,
  },
});
