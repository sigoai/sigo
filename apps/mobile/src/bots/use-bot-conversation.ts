import type { answerDecisionCard, BotConversationStore } from "@sigo/bots/client";
import type {
  BotDecisionAnswer,
  BotDocumentKind,
  BotSummary,
  GetProofDiffResponse,
  OpenLivePreviewResponse,
  UpdateBotPolicyRequest,
  UpdateBotRequest,
} from "@sigo/bots/contract";
import {
  freshStartOf,
  useBotConversationSubscription,
  useBotMutations,
  useListedBot,
  type BotConversationFailure,
  type BotConversationViewState,
  type FreshStart,
} from "@sigo/bots/headless";
import { randomUUID } from "expo-crypto";
import { useEffect, useRef } from "react";

import { mobileDeviceLabel } from "../environment/device-label.ts";
import { mobileBotTarget } from "./mobile-bot-target.ts";
import { useBotLocalTasks, type BotLocalTasks } from "./use-bot-local-tasks.ts";

export interface BotConversationActions {
  readonly state: BotConversationViewState;
  /** The Bot as the list shows it, for the page before the conversation is there. */
  readonly listedBot?: BotSummary | undefined;
  readonly liveConversation: BotConversationStore;
  readonly loading: boolean;
  readonly failure: BotConversationFailure | null;
  readonly retry: () => void;
  readonly sending: boolean;
  readonly stopping: boolean;
  readonly answeringCardId: string | null;
  readonly localTasks: BotLocalTasks;
  readonly previewBusy: boolean;
  readonly readOnlySource?: "live" | "snapshot" | undefined;
  readonly queuedEvents?: number | undefined;
  readonly quotaExhausted?: boolean | undefined;
  readonly hasEarlierMessages?: boolean | undefined;
  readonly loadingEarlier?: boolean | undefined;
  readonly loadEarlierMessages?: (() => Promise<void>) | undefined;
  readonly sendMessage: (text: string) => Promise<void>;
  readonly stopTurn: (turnId: string) => Promise<void>;
  readonly answerCard: (
    cardId: string,
    expectedVersion: number,
    answer: BotDecisionAnswer,
  ) => Promise<Awaited<ReturnType<typeof answerDecisionCard>>>;
  readonly replyCard: (cardId: string, text: string) => Promise<void>;
  readonly correctDelegated: (delegatedAnswerId: string, correction: string) => Promise<void>;
  readonly updateBotAction: (action: UpdateBotRequest["action"], name?: string) => Promise<void>;
  readonly updatePolicy: (input: Omit<UpdateBotPolicyRequest, "botId">) => Promise<void>;
  readonly saveDocument: (kind: BotDocumentKind, content: string) => Promise<void>;
  readonly freshStart: FreshStart;
  readonly removeBot: () => Promise<void>;
  readonly openPreview: (proofId: string, wake?: boolean) => Promise<OpenLivePreviewResponse>;
  readonly fetchDiff: (proofId: string, filePath?: string) => Promise<GetProofDiffResponse>;
}

export function useBotConversation({
  service,
  environmentId,
  botId,
  active,
  avoidWake = false,
  environmentName,
  now,
}: {
  readonly service: URL;
  readonly environmentId: string;
  readonly botId: string;
  readonly active: boolean;
  readonly avoidWake?: boolean | undefined;
  readonly environmentName: string;
  readonly now: number;
}): BotConversationActions {
  const target = { ...mobileBotTarget(service, environmentId), avoidWake };
  const conversation = useBotConversationSubscription(target, botId, {
    active,
    avoidWake,
    includeLiveReplyParts: false,
    snapshotWhileConnecting: true,
  });
  const listedBot = useListedBot(target.environmentKey, botId);
  const mutations = useBotMutations(target, botId, conversation.conversation, randomUUID);
  const snapshot = conversation.read?.source === "snapshot" ? conversation.read : undefined;
  const readOnlySource = avoidWake || snapshot ? "snapshot" : "live";
  const localTasks = useBotLocalTasks({
    service,
    environmentId,
    botId,
    live: active && !avoidWake && conversation.read?.source === "live",
    offline: readOnlySource === "snapshot",
    computer:
      conversation.view.bot?.runtime === "cloud"
        ? { kind: "cloud" }
        : { kind: "own", name: environmentName },
    now,
  });
  const latestSeq = conversation.view.bot?.lastMessageSeq ?? 0;
  const unread = Boolean(conversation.view.bot?.unread);
  const failed = conversation.failure !== null;
  const lastMarked = useRef<{ key: string; seq: number } | undefined>(undefined);
  const readKey = JSON.stringify([target.environmentKey, botId]);
  const markRead = mutations.markRead.mutate;
  useEffect(() => {
    if (!active || failed || !unread || readOnlySource === "snapshot") return;
    if (lastMarked.current?.key === readKey && lastMarked.current.seq >= latestSeq) return;
    lastMarked.current = { key: readKey, seq: latestSeq };
    markRead(latestSeq);
  }, [active, failed, unread, readOnlySource, readKey, latestSeq, markRead]);

  return {
    state: conversation.view,
    listedBot,
    liveConversation: conversation.conversation,
    loading: conversation.isLoading,
    failure: conversation.failure,
    retry: conversation.retry,
    sending: mutations.sendMessage.isPending,
    stopping: mutations.stopTurn.isPending,
    answeringCardId: mutations.answerDecision.isPending
      ? mutations.answerDecision.variables.cardId
      : null,
    localTasks,
    previewBusy: mutations.openPreview.isPending,
    readOnlySource,
    queuedEvents: snapshot?.presence?.queuedCount ?? 0,
    quotaExhausted:
      snapshot?.presence?.quotaExhausted || conversation.view.bot?.status === "quota_exhausted",
    hasEarlierMessages: conversation.hasEarlierMessages,
    loadingEarlier: conversation.loadingEarlier,
    loadEarlierMessages: conversation.loadEarlierMessages,
    async sendMessage(text) {
      const trimmed = text.trim();
      if (trimmed) await mutations.sendMessage.mutateAsync(trimmed);
    },
    async stopTurn(turnId) {
      await mutations.stopTurn.mutateAsync(turnId);
    },
    answerCard: (cardId, expectedVersion, answer) =>
      mutations.answerDecision.mutateAsync({
        cardId,
        expectedVersion,
        answer,
        deviceLabel: mobileDeviceLabel().name,
      }),
    async replyCard(cardId, text) {
      await mutations.replyDecision.mutateAsync({ cardId, text: text.trim() });
    },
    async correctDelegated(delegatedAnswerId, correction) {
      await mutations.correctDelegated.mutateAsync({
        delegatedAnswerId,
        correction: correction.trim(),
      });
    },
    async updateBotAction(action, name) {
      await mutations.updateBot.mutateAsync({ action, ...(name !== undefined && { name }) });
    },
    async updatePolicy(input) {
      await mutations.updatePolicy.mutateAsync(input);
    },
    async saveDocument(kind, content) {
      await mutations.saveDocument.mutateAsync({ kind, content });
    },
    freshStart: freshStartOf(mutations.startFresh, conversation.view, readOnlySource === "live"),
    async removeBot() {
      await mutations.deleteBot.mutateAsync();
    },
    openPreview: (proofId, wake) => mutations.openPreview.mutateAsync({ proofId, wake }),
    fetchDiff: mutations.fetchProofDiff,
  };
}
