import {
  GONE_CONVERSATION_NOTICE,
  UNSENT_WORDS_BACK_NOTICE,
  NEW_BOT_CONVERSATION,
  WAITING_BOT_CONVERSATION,
  botConversationListView,
  cardsOfConversation,
  conversationOfCard,
} from "@sigo/bots/contract";
import {
  freshStartOf,
  longestWaitingConversation,
  useLeaveGoneConversation,
  useOpenConversation,
  waitingConversations,
  type LocalTaskCards,
} from "@sigo/bots/headless";
import { withTextBack } from "@sigo/conversations/client";
import { useEffect, useEffectEvent, useState } from "react";

import { usePersonLooks } from "../../ui/lib/person-looks.ts";
import type { OpenRoutine } from "../routines/routine-detail.tsx";
import { useBotRoutines, useRoutineConversations } from "../routines/routines-api.ts";
import { useForgetDeletedBotDrafts, type BotPageDrafts } from "./bot-draft-storage.ts";
import { newOperationId, type useBotConversation } from "./bots-api.ts";
import { useBotConversationActions } from "./use-bot-conversation-actions.ts";

/** The conversation that the address of the page names, and the way to another one. */
export interface BotConversationAddress {
  /** None is the Main conversation, `new` is one that nothing was sent in yet, and `waiting` the one that waits longest. */
  readonly id: string | undefined;
  /**
   * `replace` leaves no step for Back, for an address that names nothing to go back to. An address that goes on forgets
   * which decision it asked for; with `card` it keeps it, because the card is in this conversation.
   */
  readonly go: (id: string | undefined, how?: "push" | "replace" | "card") => void;
}

/**
 * Which conversation stands on the Bot's page: its Main conversation, a Side conversation, a new one, or the
 * conversation of a Routine. A push is resolved from the Bot's own history before either transcript is shown or marked.
 */
export function useBotPageConversation(
  environmentId: string,
  botId: string,
  decision: string | undefined,
  controller: ReturnType<typeof useBotConversation>,
  address: BotConversationAddress,
  drafts: Pick<BotPageDrafts, "move" | "write">,
  /** What the Local Tasks of the Bot ask. Each asks where the owner asked for it. */
  tasks: Pick<LocalTaskCards, "cards" | "loading">,
) {
  const online = controller.readOnlySource === "live";
  const { view, failure } = controller;
  const { bot, decisionCards, conversationList } = view;
  const mainId = bot?.ownerConversationId;
  const routines = useBotRoutines(environmentId, botId, online);
  const { conversations, pending, retry } = useRoutineConversations(
    environmentId,
    botId,
    online,
    routines.data?.routines,
  );
  const [routine, setRoutine] = useState<OpenRoutine>();
  const [taken, setTaken] = useState<string>();
  const [asking, setAsking] = useState<{
    readonly conversationId: string | undefined;
    readonly answers: boolean;
  }>();
  const card = decisionCards.find((entry) => entry.id === decision);
  const cardIn = card && conversationOfCard(card, view);
  // A card of a Side conversation is shown there, and the address says so.
  const cardSide = cardIn === mainId ? undefined : cardIn;
  const push =
    decision?.startsWith("routine:") || (card && cardIn === undefined) ? decision : undefined;
  const linked =
    push &&
    conversations.find(({ hit }) =>
      card
        ? hit.conversationId === card.conversationId
        : push === `routine:${hit.routineId}:${hit.turnId}`,
    );
  const unresolved = Boolean(push && !linked && taken !== push);
  // Until the list of conversations is here, nothing says that the card is not in one of them.
  const resolving =
    unresolved && online && (routines.isLoading || pending || !conversationList.length);
  const linkFailure =
    unresolved && !resolving
      ? {
          title: "This Routine conversation did not load",
          description: online
            ? "Try again or open the Routine to check its history."
            : "Reconnect the computer and try again.",
          retryable: online,
        }
      : undefined;
  if (taken !== push && (!push || linked)) {
    setTaken(push);
    if (linked) setRoutine(linked);
  }

  // The row of a Bot that needs its owner leads to what waits longest, once all of it is known.
  const seeks = address.id === WAITING_BOT_CONVERSATION;
  const listed = controller.online || (!online && conversationList.length > 0);
  const waitsIn =
    seeks && listed && !tasks.loading ? longestWaitingConversation(view, tasks.cards) : undefined;
  const named = seeks ? (waitsIn ?? address.id) : address.id;
  // The link of a card names no conversation, so the card's own stands here before the address says so.
  const requested = named ?? (decision ? cardSide : undefined);
  const looks = usePersonLooks();
  const [goneNotice, setGoneNotice] = useState<string>();
  const standing = useOpenConversation(controller.target, botId, controller, requested, {
    online,
    waitsFor: controller.waitsFor,
    // The Routine conversation marks itself. Main and a Side conversation advance only their own sequence.
    reading: looks && !failure && !routine && !unresolved,
    newOperationId,
    newUuid: () => crypto.randomUUID(),
    moveDraft: drafts.move,
    giveBack(words) {
      drafts.write(undefined, (current) => withTextBack(current, words));
      setGoneNotice(UNSENT_WORDS_BACK_NOTICE);
    },
    onOpened: (id) => address.go(id, "replace"),
  });
  const { open, owner, list, working } = standing;
  const changes = useBotConversationActions(controller.target, botId, controller.conversation, {
    online,
    list: conversationList,
    working,
  });
  // What was typed in a conversation goes with it, also when another device deleted it.
  useForgetDeletedBotDrafts(environmentId, botId, standing.kept);
  useLeaveGoneConversation(open, changes.deleted, (byOwner) => {
    if (!byOwner) setGoneNotice(GONE_CONVERSATION_NOTICE);
    address.go(undefined, "replace");
  });
  const go = useEffectEvent(address.go);
  useEffect(() => {
    if (cardSide && decision && address.id === undefined) go(cardSide, "card");
  }, [cardSide, decision, address.id]);
  useEffect(() => {
    if (waitsIn !== undefined) go(waitsIn === mainId ? undefined : waitsIn, "replace");
  }, [waitsIn, mainId]);

  const side = open?.kind === "side" ? open : undefined;
  const waiting = waitingConversations(standing, view, tasks.cards);
  /** `id` is a conversation of the list, or the one of a Task, whose card Main asks. */
  const freshStartOfConversation = (id: string | undefined) =>
    freshStartOf(
      controller.startFresh,
      id === undefined || id === mainId
        ? view
        : {
            activeTurn: id === side?.id ? (owner.content?.activeTurn ?? null) : null,
            decisionCards: cardsOfConversation(id, view),
          },
      online,
      id === mainId ? undefined : id,
    );
  const freshStartId = asking?.conversationId;
  const shown = routine ? undefined : (side?.id ?? (open?.kind === "main" ? mainId : undefined));

  return {
    routine,
    setRoutine,
    conversations,
    resolving,
    linkFailure,
    retryLink: () => {
      routines.invalidate();
      retry();
    },
    decision: linked ? undefined : decision,
    mainCards: cardsOfConversation(mainId, view),
    claimProposalUrl: routines.claimProposalUrl,
    invalidate: routines.invalidate,
    /** What stands in the place of the conversation when no Routine conversation does. */
    open,
    owner,
    /** The cards of the Side conversation that is open. */
    sideCards: cardsOfConversation(side?.id, view),
    /** The question `Start fresh?`, while it is asked. */
    freshStart: asking && {
      state: freshStartOfConversation(freshStartId),
      place:
        freshStartId === undefined || freshStartId === mainId
          ? ("main" as const)
          : ("side" as const),
      /** A message waits for it, whose answer says more than a word that it worked. */
      answers: asking.answers,
      onClose: () => setAsking(undefined),
    },
    /** Asks it of the conversation that `card` came from, or else of the one that is open. */
    askFreshStart: (card?: { readonly conversationId: string }) => {
      controller.startFresh.reset();
      // Over the conversation of a Routine, Settings is about the Main conversation.
      setAsking({
        conversationId: card?.conversationId ?? (routine ? undefined : side?.id),
        answers: card !== undefined,
      });
    },
    /** What the owner can do with a Side conversation now; nothing while the computer is away. */
    changes: changes.actions,
    /** The open conversation is archived, and the next message in it brings it back. */
    archived: side?.summary !== undefined && side.summary.archivedAt !== null,
    /** What is in the way of an answer in the open conversation. */
    hindered: {
      /** The older messages of the open conversation could not be summed up. */
      failedSummary:
        shown !== undefined && list.find(({ id }) => id === shown)?.summaryFailed
          ? {
              trying: controller.sumUp.isPending && controller.sumUp.variables === shown,
              // When it fails once more, the line is still there and says so.
              onTryAgain: online ? () => controller.sumUp.mutate(shown) : undefined,
            }
          : undefined,
    },
    /** Which draft the message field holds: none names the one of the Main conversation. */
    draftOf: side?.id ?? (open?.kind === "new" ? NEW_BOT_CONVERSATION : undefined),
    list: botConversationListView(list, {
      openId: shown,
      waiting,
      working: new Set(working),
    }),
    /** Why the page shows the Main conversation and not the one that its address named. */
    goneNotice,
    /** Goes to a conversation of the list; none is the Main conversation. */
    show(id: string | undefined) {
      setGoneNotice(undefined);
      setRoutine(undefined);
      address.go(id === mainId ? undefined : id);
    },
  };
}
