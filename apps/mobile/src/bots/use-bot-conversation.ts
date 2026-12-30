import type { answerDecisionCard, BotConversationStore } from "@sigo/bots/client";
import {
  botConversationListView,
  type BotConversationListView,
  type BotDecisionAnswer,
  type BotDecisionCardView,
  type BotDocumentKind,
  type BotMessageInput,
  type BotSummary,
  type BotTurnWait,
  type OpenBotConversation,
  type OpenLivePreviewResponse,
  type UpdateBotPolicyRequest,
  type UpdateBotRequest,
} from "@sigo/bots/contract";
import {
  freshStartOf,
  useBotConversationSubscription,
  useBotMutations,
  useListedBot,
  useOpenConversation,
  waitingConversations,
  type BotActionTarget,
  type OutsideWindow,
  type BotConversationFailure,
  type BotConversationViewState,
  type FreshStart,
} from "@sigo/bots/headless";
import { routinesQueryOptions, useRoutineConversations } from "@sigo/routines/headless";
import { useQuery } from "@tanstack/react-query";
import { randomUUID } from "expo-crypto";

import { mobileDeviceLabel } from "../environment/device-label.ts";
import { useForgetDeletedBotDrafts } from "../terminal-drafts.ts";
import type { RoutineSelection } from "./bot-routine-conversation.tsx";
import { mobileBotTarget } from "./mobile-bot-target.ts";
import { useBotLocalTasks, type BotLocalTasks } from "./use-bot-local-tasks.ts";

export interface BotConversationActions {
  /** The Bot, and the messages and the turn of the conversation that this page shows. */
  readonly state: BotConversationViewState;
  /** What stands on this page: Main, a Side conversation, or a new one. */
  readonly open?: OpenBotConversation | undefined;
  /** The messages of the Side conversation of this page are not here yet. */
  readonly loadingConversation?: boolean | undefined;
  /** The cards that ask in the conversation of this page. */
  readonly cards: readonly BotDecisionCardView[];
  /** The Side conversation that holds the linked card, while this page shows Main. */
  readonly cardSide?: string | undefined;
  /** What the turn of this Side conversation waits for, as long as the computer says so. */
  readonly waits?: BotTurnWait | undefined;
  readonly conversations: BotConversationListView;
  /** The conversations in which the Bot answers now. */
  readonly working: readonly string[];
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
  readonly sendMessage: (message: BotMessageInput) => Promise<void>;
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

const CONVERSATION_NOT_READ: BotConversationFailure = {
  kind: "connection",
  title: "Could not read this conversation",
  description: "The computer did not reply. The Bot may still be working.",
  retryable: true,
};

/** A Bot with one of its conversations: Main, a Side conversation, or one that is not begun. */
export function useBotConversation({
  service,
  environmentId,
  botId,
  active,
  avoidWake = false,
  requested,
  onOpened,
  decision,
  reading,
  environmentName,
  now,
}: {
  readonly service: URL;
  readonly environmentId: string;
  readonly botId: string;
  readonly active: boolean;
  /** The Side conversation of this page, or `NEW_BOT_CONVERSATION`. None is Main. */
  readonly requested?: string | undefined;
  /** The first message of a new conversation arrived, and the conversation has this ID. */
  readonly onOpened?: ((conversationId: string) => void) | undefined;
  readonly decision?: string | undefined;
  /** Whether the person looks at the conversation of this page. */
  readonly reading: boolean;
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
  const { bot, decisionCards, conversationList } = conversation.view;
  const mainId = bot?.ownerConversationId;
  const linked = decisionCards.find(({ id }) => id === decision)?.conversationId;
  const cardSide =
    requested === undefined
      ? conversationList.find(({ id, scope }) => scope === "side" && id === linked)?.id
      : undefined;
  const thread = useOpenConversation(target, botId, conversation, requested, {
    online: readOnlySource === "live",
    newOperationId: randomUUID,
    newUuid: randomUUID,
    reading:
      active &&
      reading &&
      conversation.failure === null &&
      // Main is not read on the way to the conversation of a linked card, and until the stream
      // answers nothing says that there is none.
      (requested !== undefined || !decision || (conversation.online && !cardSide)),
    onOpened: (id) => onOpened?.(id),
  });
  const { open, owner, list: conversations, working } = thread;
  useForgetDeletedBotDrafts(
    { serviceOrigin: service.origin, environmentId, botId },
    // A list from before the stream answered may lack a conversation, so it forgets nothing.
    conversation.online && conversationList.length
      ? [...conversationList.map(({ id }) => id), ...(requested === undefined ? [] : [requested])]
      : undefined,
  );
  const aside = requested !== undefined && open?.kind !== "main";
  const sides = new Set(conversations.flatMap(({ id, scope }) => (scope === "side" ? [id] : [])));
  /** What is asked outside of the Side conversations is asked in Main. */
  const cardsOf = (id: string) =>
    decisionCards.filter((card) =>
      sides.has(id) ? card.conversationId === id : !sides.has(card.conversationId),
    );
  const side = open?.kind === "side" ? open : undefined;

  return {
    state: aside
      ? {
          ...conversation.view,
          items: owner.content?.items ?? [],
          activeTurn: owner.content?.activeTurn ?? null,
        }
      : conversation.view,
    open,
    loadingConversation: aside && open?.kind !== "new" && !owner.content,
    cards: aside
      ? decisionCards.filter((card) => card.conversationId === side?.id)
      : cardsOf(mainId ?? ""),
    cardSide,
    waits: readOnlySource === "live" ? side?.summary?.waitingTurn : undefined,
    conversations: botConversationListView(conversations, {
      openId: side?.id ?? (reading ? mainId : undefined),
      waiting: waitingConversations(thread, cardsOf, localTasks.cards),
      working: new Set(working),
    }),
    working,
    routineReports: reports.conversations,
    target,
    savedOutside: snapshot?.snapshot.outsideConversations,
    listedBot,
    liveConversation: conversation.conversation,
    loading: conversation.isLoading,
    failure:
      conversation.failure ??
      (aside && owner.failed && !owner.content ? CONVERSATION_NOT_READ : null),
    retry: owner.failed && !conversation.failure ? owner.retry : conversation.retry,
    sending: owner.send.isPending,
    stopping: owner.stop.isPending,
    answeringCardId: mutations.answerDecision.isPending
      ? mutations.answerDecision.variables.cardId
      : null,
    localTasks,
    previewBusy: mutations.openPreview.isPending,
    readOnlySource,
    queuedEvents: snapshot?.presence?.queuedCount ?? 0,
    quotaExhausted: snapshot?.presence?.quotaExhausted || bot?.status === "quota_exhausted",
    hasEarlierMessages: !aside && conversation.hasEarlierMessages,
    loadingEarlier: conversation.loadingEarlier,
    loadEarlierMessages: conversation.loadEarlierMessages,
    async sendMessage(message) {
      await owner.send.mutateAsync(message);
    },
    async stopTurn(turnId) {
      await owner.stop.mutateAsync(turnId);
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
