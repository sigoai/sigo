import type { answerDecisionCard, BotConversationStore } from "@sigo/bots/client";
import {
  botConversationListView,
  cardsOfConversation,
  conversationOfCard,
  type BotConversationListView,
  type BotDecisionAnswer,
  type BotDecisionCardView,
  type BotDocumentKind,
  type BotSummary,
  type MessageWait,
  type OpenBotConversation,
  type OpenLivePreviewResponse,
  type UpdateBotPolicyRequest,
} from "@sigo/bots/contract";
import {
  freshStartOf,
  useBotConversationSubscription,
  useBotMutations,
  useListedBot,
  useMessageWait,
  useOpenConversation,
  waitingConversations,
  type BotActionTarget,
  type OutsideWindow,
  type BotConversationFailure,
  type BotConversationViewState,
  type FreshStart,
  type OutgoingConversation,
} from "@sigo/bots/headless";
import { withTextBack } from "@sigo/conversations/client";
import { routinesQueryOptions, useRoutineConversations } from "@sigo/routines/headless";
import { useQuery } from "@tanstack/react-query";
import { randomUUID } from "expo-crypto";
import { useState } from "react";

import { mobileDeviceLabel } from "../environment/device-label.ts";
import { botDrafts, useForgetDeletedBotDrafts } from "../terminal-drafts.ts";
import { withAnswerOnItsWay, withReplyOnItsWay } from "./answer-on-its-way.ts";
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
  /** A conversation was deleted before a message reached it, and its words are in the field of Main. */
  readonly wordsBack?: boolean | undefined;
  /** The Side conversation that holds the linked card, while this page shows Main. */
  readonly cardSide?: string | undefined;
  /** The older messages of this conversation could not be summed up. */
  readonly failedSummary?:
    | {
        readonly trying: boolean;
        /** Undefined while the computer is away. */
        readonly onTryAgain: (() => void) | undefined;
      }
    | undefined;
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
  /** What this phone wrote in the conversation of this page and the computer has not confirmed. */
  readonly outgoing: OutgoingConversation;
  /** What keeps a message on this phone while the computer cannot be reached. */
  readonly waitsFor: MessageWait;
  readonly stopping: boolean;
  readonly answeringCardId: string | null;
  readonly localTasks: BotLocalTasks;
  readonly previewBusy: boolean;
  readonly readOnlySource?: "live" | "snapshot" | undefined;
  readonly quotaExhausted?: boolean | undefined;
  readonly hasEarlierMessages?: boolean | undefined;
  readonly loadingEarlier?: boolean | undefined;
  readonly loadEarlierMessages?: (() => Promise<void>) | undefined;
  readonly stopTurn: (turnId: string) => Promise<void>;
  readonly answerCard: (
    cardId: string,
    expectedVersion: number,
    answer: BotDecisionAnswer,
  ) => Promise<Awaited<ReturnType<typeof answerDecisionCard>>>;
  /** `operationId` is the row of the message that the words become. */
  readonly replyCard: (cardId: string, text: string, operationId: string) => Promise<void>;
  readonly updateBotAction: (action: "pause" | "resume") => Promise<void>;
  readonly updatePolicy: (input: Omit<UpdateBotPolicyRequest, "botId">) => Promise<void>;
  readonly saveDocument: (kind: BotDocumentKind, content: string) => Promise<void>;
  /** Takes the id of a memory receipt. */
  readonly undoMemory: (changeId: string) => Promise<void>;
  /** Of Main. */
  readonly freshStart: FreshStart;
  /** Of the conversation with this ID: a Side conversation, or the one of a Task, whose card Main asks. */
  readonly freshStartIn: (conversationId: string) => FreshStart;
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
  quotaExhausted = false,
  requested,
  moveDraft,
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
  /** What was typed since the first message left belongs to the conversation that it opened. */
  readonly moveDraft?: ((from: string, to: string) => void) | undefined;
  /** The first message of a new conversation arrived, and the conversation has this ID. */
  readonly onOpened?: ((conversationId: string) => void) | undefined;
  readonly decision?: string | undefined;
  /** Whether the person looks at the conversation of this page. */
  readonly reading: boolean;
  readonly avoidWake?: boolean | undefined;
  /** The time of the Cloud computer is used up for today. */
  readonly quotaExhausted?: boolean | undefined;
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
  const { answerDecision, replyDecision } = mutations;
  const sentAnswer = answerDecision.isPending
    ? answerDecision.variables
    : replyDecision.isPending
      ? {
          cardId: replyDecision.variables.cardId,
          answer: { kind: "text" as const, text: replyDecision.variables.text },
        }
      : undefined;
  const view: BotConversationViewState = {
    ...conversation.view,
    decisionCards: withAnswerOnItsWay(
      conversation.view.decisionCards,
      sentAnswer && { ...sentAnswer, answeredBy: mobileDeviceLabel().name },
    ),
  };
  const { bot, decisionCards } = view;
  const mainId = bot?.ownerConversationId;
  const linked = decisionCards.find(({ id }) => id === decision);
  const cardIn = linked && conversationOfCard(linked, view);
  const cardSide = requested === undefined && cardIn !== mainId ? cardIn : undefined;
  const waitsFor = useMessageWait(quotaExhausted);
  const draftTarget = { serviceOrigin: service.origin, environmentId, botId };
  const [wordsBack, setWordsBack] = useState(false);
  const standing = useOpenConversation(target, botId, conversation, requested, {
    online: readOnlySource === "live",
    waitsFor,
    newOperationId: randomUUID,
    newUuid: randomUUID,
    reading:
      active &&
      reading &&
      conversation.failure === null &&
      // Main is not read on the way to the conversation of a linked card, and until the stream
      // answers nothing says that there is none.
      (requested !== undefined || !decision || (conversation.online && !cardSide)),
    moveDraft: (from, to) => moveDraft?.(from, to),
    giveBack(words) {
      botDrafts.set(draftTarget, (current) => withTextBack(current, words));
      setWordsBack(true);
    },
    onOpened: (id) => onOpened?.(id),
  });
  const { open, owner, list: conversations, working } = standing;
  useForgetDeletedBotDrafts(draftTarget, standing.kept);
  const aside = requested !== undefined && open?.kind !== "main";
  const side = open?.kind === "side" ? open : undefined;

  const here = aside ? side?.id : mainId;
  const { sumUp } = mutations;

  return {
    state: aside
      ? {
          ...view,
          items: owner.content?.items ?? [],
          activeTurn: owner.content?.activeTurn ?? null,
        }
      : view,
    open,
    wordsBack,
    loadingConversation: aside && open?.kind !== "new" && !owner.content,
    cards: cardsOfConversation(here, view),
    cardSide,
    failedSummary:
      here !== undefined && conversations.find(({ id }) => id === here)?.summaryFailed
        ? {
            trying: sumUp.isPending && sumUp.variables === here,
            // When it fails once more, the line is still there and says so.
            onTryAgain: readOnlySource === "live" ? () => sumUp.mutate(here) : undefined,
          }
        : undefined,
    conversations: botConversationListView(conversations, {
      openId: side?.id ?? (reading ? mainId : undefined),
      waiting: waitingConversations(standing, view, localTasks.cards),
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
    outgoing: withReplyOnItsWay(
      owner.outgoing,
      replyDecision.isPending ? replyDecision.variables : undefined,
      { conversationId: here, items: owner.content?.items ?? [], now },
    ),
    waitsFor,
    stopping: owner.stop.isPending,
    answeringCardId: mutations.answerDecision.isPending
      ? mutations.answerDecision.variables.cardId
      : null,
    localTasks,
    previewBusy: mutations.openPreview.isPending,
    readOnlySource,
    quotaExhausted: snapshot?.presence?.quotaExhausted || bot?.status === "quota_exhausted",
    hasEarlierMessages: !aside && conversation.hasEarlierMessages,
    loadingEarlier: conversation.loadingEarlier,
    loadEarlierMessages: conversation.loadEarlierMessages,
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
    async replyCard(cardId, text, operationId) {
      await mutations.replyDecision.mutateAsync({ cardId, text: text.trim(), operationId });
    },
    async updateBotAction(action) {
      await mutations.updateBot.mutateAsync({ action });
    },
    async updatePolicy(input) {
      await mutations.updatePolicy.mutateAsync(input);
    },
    async saveDocument(kind, content) {
      await mutations.saveDocument.mutateAsync({ kind, content });
    },
    async undoMemory(changeId) {
      await mutations.undoMemory.mutateAsync(changeId);
    },
    freshStart: freshStartOf(mutations.startFresh, conversation.view, readOnlySource === "live"),
    freshStartIn: (id) =>
      freshStartOf(
        mutations.startFresh,
        id === mainId
          ? conversation.view
          : {
              activeTurn: id === side?.id ? (owner.content?.activeTurn ?? null) : null,
              decisionCards: cardsOfConversation(id, conversation.view),
            },
        readOnlySource === "live",
        id === mainId ? undefined : id,
      ),
    async removeBot() {
      await mutations.deleteBot.mutateAsync();
    },
    openPreview: (attemptId, wake) => mutations.openPreview.mutateAsync({ attemptId, wake }),
  };
}
