import type { answerDecisionCard, BotConversationStore } from "@sigo/bots/client";
import type {
  BotDecisionAnswer,
  BotDocumentKind,
  BotSummary,
  OpenLivePreviewResponse,
  UpdateBotPolicyRequest,
  UpdateBotRequest,
} from "@sigo/bots/contract";
import {
  freshStartOf,
  useBotConversationSubscription,
  useBotMutations,
  useListedBot,
  type BotActionTarget,
  type OutsideWindow,
  type BotConversationFailure,
  type BotConversationViewState,
  type FreshStart,
} from "@sigo/bots/headless";
import { routinesQueryOptions, useRoutineConversations } from "@sigo/routines/headless";
import { useQuery } from "@tanstack/react-query";
import { randomUUID } from "expo-crypto";
import { useEffect, useRef } from "react";

import { mobileDeviceLabel } from "../environment/device-label.ts";
import type { RoutineSelection } from "./bot-routine-conversation.tsx";
import { mobileBotTarget } from "./mobile-bot-target.ts";
import { useBotLocalTasks, type BotLocalTasks } from "./use-bot-local-tasks.ts";

export interface BotConversationActions {
  readonly state: BotConversationViewState;
  readonly routineReports?: readonly RoutineSelection[];
  /** The computer of the Bot, for what is read beside the conversation. */
  readonly target: BotActionTarget;
  readonly savedOutside?: readonly OutsideWindow[] | undefined;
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
  readonly updateBotAction: (action: UpdateBotRequest["action"], name?: string) => Promise<void>;
  readonly updatePolicy: (input: Omit<UpdateBotPolicyRequest, "botId">) => Promise<void>;
  readonly saveDocument: (kind: BotDocumentKind, content: string) => Promise<void>;
  readonly freshStart: FreshStart;
  readonly removeBot: () => Promise<void>;
  readonly openPreview: (attemptId: string, wake?: boolean) => Promise<OpenLivePreviewResponse>;
}

export function useBotConversation({
  service,
  environmentId,
  botId,
  active,
  avoidWake = false,
  readingMain,
  environmentName,
  now,
}: {
  readonly service: URL;
  readonly environmentId: string;
  readonly botId: string;
  readonly active: boolean;
  readonly readingMain: boolean;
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
  const live = active && readOnlySource === "live" && !!conversation.view.bot;
  const list = useQuery({
    ...routinesQueryOptions(target.environmentKey, target.rpc, botId, live),
    refetchInterval: 15000,
  });
  const reports = useRoutineConversations(target, botId, live, list.data?.routines);
  const latestSeq = conversation.view.bot?.lastMessageSeq ?? 0;
  const unread = readingMain && latestSeq > (conversation.view.bot?.readSeq ?? 0);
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
    routineReports: reports.conversations,
    target,
    savedOutside: snapshot?.snapshot.outsideConversations,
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
      if (trimmed) await mutations.sendMessage.mutateAsync({ text: trimmed });
    },
    async stopTurn(turnId) {
      await mutations.stopTurn.mutateAsync(turnId);
    },
    answerCard: async (cardId, expectedVersion, answer) => {
      const result = await mutations.answerDecision.mutateAsync({
        cardId,
        expectedVersion,
        answer,
        deviceLabel: mobileDeviceLabel().name,
      });
      if (
        result.ok &&
        conversation.view.decisionCards.some((c) => c.id === cardId && c.kind === "setting")
      )
        void list.refetch();
      return result;
    },
    async replyCard(cardId, text) {
      await mutations.replyDecision.mutateAsync({ cardId, text: text.trim() });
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
    openPreview: (attemptId, wake) => mutations.openPreview.mutateAsync({ attemptId, wake }),
  };
}
