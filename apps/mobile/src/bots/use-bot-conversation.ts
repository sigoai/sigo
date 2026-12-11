import type { answerDecisionCard, BotConversationStore } from "@sigo/bots/client";
import type {
  BotDecisionAnswer,
  BotDocumentKind,
  GetProofDiffResponse,
  OpenLivePreviewResponse,
  UpdateBotPolicyRequest,
  UpdateBotRequest,
} from "@sigo/bots/contract";
import {
  useBotConversationSubscription,
  useBotMutations,
  type BotConversationViewState,
} from "@sigo/bots/headless";
import { useShallow } from "@sigo/state/react";
import { randomUUID } from "expo-crypto";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { mobileDeviceLabel } from "../environment/device-label.ts";
import { mobileBotTarget } from "./mobile-bot-target.ts";

export interface BotConversationActions {
  readonly state: BotConversationViewState;
  readonly liveConversation: BotConversationStore;
  readonly loading: boolean;
  readonly error: string | null;
  readonly sending: boolean;
  readonly answeringCardId: string | null;
  readonly previewBusy: boolean;
  readonly readOnlySource?: "live" | "snapshot" | undefined;
  readonly queuedEvents?: number | undefined;
  readonly quotaExhausted?: boolean | undefined;
  readonly hasEarlierMessages?: boolean | undefined;
  readonly loadingEarlier?: boolean | undefined;
  readonly loadEarlierMessages?: (() => Promise<void>) | undefined;
  readonly sendMessage: (text: string) => Promise<void>;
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
}: {
  readonly service: URL;
  readonly environmentId: string;
  readonly botId: string;
  readonly active: boolean;
  readonly avoidWake?: boolean | undefined;
}): BotConversationActions {
  const target = { ...mobileBotTarget(service, environmentId), avoidWake };
  const conversation = useBotConversationSubscription(target, botId, { active, avoidWake });
  const mutations = useBotMutations(target, botId, conversation.conversation, randomUUID);
  const snapshot = conversation.read?.source === "snapshot" ? conversation.read : undefined;
  const readOnlySource = avoidWake || snapshot ? "snapshot" : "live";
  const latestSeq = conversation.view.bot?.lastMessageSeq ?? 0;
  const unread = Boolean(conversation.view.bot?.unread);
  const lastMarked = useRef<{ key: string; seq: number } | undefined>(undefined);
  const readKey = JSON.stringify([target.environmentKey, botId]);
  const markRead = mutations.markRead.mutate;
  useEffect(() => {
    if (!active || !unread || readOnlySource === "snapshot") return;
    if (lastMarked.current?.key === readKey && lastMarked.current.seq >= latestSeq) return;
    lastMarked.current = { key: readKey, seq: latestSeq };
    markRead(latestSeq);
  }, [active, unread, readOnlySource, readKey, latestSeq, markRead]);

  const { activeTurn, ...history } = conversation.view;
  const turnId = activeTurn?.turnId;
  const startedAt = activeTurn?.startedAt;
  // The shell observes turn identity. The Live reply observes part text directly.
  const identity = useMemo(
    () =>
      turnId !== undefined && startedAt !== undefined ? { turnId, startedAt, parts: [] } : null,
    [turnId, startedAt],
  );
  const state = useShallow((view: BotConversationViewState) => view)({
    ...history,
    activeTurn: identity,
  });

  const latest = useRef({ mutations, loadEarlier: conversation.loadEarlierMessages });
  useLayoutEffect(() => {
    latest.current = { mutations, loadEarlier: conversation.loadEarlierMessages };
  }, [mutations, conversation.loadEarlierMessages]);
  // Keep action identities stable while the subscription owner receives stream deltas.
  const [actions] = useState(() => ({
    loadEarlierMessages: () => latest.current.loadEarlier(),
    async sendMessage(text: string) {
      const trimmed = text.trim();
      if (trimmed) await latest.current.mutations.sendMessage.mutateAsync(trimmed);
    },
    answerCard: (cardId: string, expectedVersion: number, answer: BotDecisionAnswer) =>
      latest.current.mutations.answerDecision.mutateAsync({
        cardId,
        expectedVersion,
        answer,
        deviceLabel: mobileDeviceLabel().name,
      }),
    async replyCard(cardId: string, text: string) {
      await latest.current.mutations.replyDecision.mutateAsync({ cardId, text: text.trim() });
    },
    async correctDelegated(delegatedAnswerId: string, correction: string) {
      await latest.current.mutations.correctDelegated.mutateAsync({
        delegatedAnswerId,
        correction: correction.trim(),
      });
    },
    async updateBotAction(action: UpdateBotRequest["action"], name?: string) {
      await latest.current.mutations.updateBot.mutateAsync({
        action,
        ...(name !== undefined && { name }),
      });
    },
    async updatePolicy(input: Omit<UpdateBotPolicyRequest, "botId">) {
      await latest.current.mutations.updatePolicy.mutateAsync(input);
    },
    async saveDocument(kind: BotDocumentKind, content: string) {
      await latest.current.mutations.saveDocument.mutateAsync({ kind, content });
    },
    async removeBot() {
      await latest.current.mutations.deleteBot.mutateAsync();
    },
    openPreview: (proofId: string, wake?: boolean) =>
      latest.current.mutations.openPreview.mutateAsync({ proofId, wake }),
    fetchDiff: (proofId: string, filePath?: string) =>
      latest.current.mutations.fetchProofDiff(proofId, filePath),
  }));

  return useShallow((result: BotConversationActions) => result)({
    ...actions,
    state,
    liveConversation: conversation.conversation,
    loading: conversation.isLoading,
    error: conversation.isError
      ? avoidWake
        ? "Offline snapshot unavailable."
        : "Connection paused. Reconnecting..."
      : null,
    sending: mutations.sendMessage.isPending,
    answeringCardId: mutations.answerDecision.isPending
      ? mutations.answerDecision.variables.cardId
      : null,
    previewBusy: mutations.openPreview.isPending,
    readOnlySource,
    queuedEvents: snapshot?.presence?.queuedCount ?? 0,
    quotaExhausted:
      snapshot?.presence?.quotaExhausted || conversation.view.bot?.status === "quota_exhausted",
    hasEarlierMessages: conversation.hasEarlierMessages,
    loadingEarlier: conversation.loadingEarlier,
  });
}
