import type { BotConversationContent } from "@sigo/bots/client";
import {
  NEW_BOT_CONVERSATION,
  botConversationListView,
  mainConversationSummary,
  openBotConversation,
} from "@sigo/bots/contract";
import {
  freshStartOf,
  useBotConversationActivity,
  useOwnerConversation,
  waitingAsks,
  type LocalTaskCard,
  type OwnerConversationPlace,
} from "@sigo/bots/headless";
import { useEffect, useEffectEvent, useState } from "react";

import type { OpenRoutine } from "../routines/routine-detail.tsx";
import { useBotRoutines, useRoutineConversations } from "../routines/routines-api.ts";
import { useForgetDeletedBotDrafts } from "./bot-draft-storage.ts";
import { newOperationId, type useBotConversation } from "./bots-api.ts";
import { useBotConversationActions } from "./use-bot-conversation-actions.ts";

/** The conversation that the address of the page names, and the way to another one. */
export interface BotConversationAddress {
  /** None is the Main conversation; `new` is one that nothing was sent in yet. */
  readonly id: string | undefined;
  /** `replace` leaves no step for Back, for an address that names nothing to go back to. */
  readonly go: (id: string | undefined, how?: "push" | "replace") => void;
}

const newConversationId = () => `side_${crypto.randomUUID()}`;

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
  /** What the Local Tasks of the Bot ask. They ask in its Main conversation. */
  taskCards: readonly LocalTaskCard[],
) {
  const online = controller.readOnlySource === "live";
  const {
    view: { bot, decisionCards, outsideConversations, conversationList },
    failure,
    read,
  } = controller;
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
  const card = decisionCards.find((entry) => entry.id === decision);
  // A card of a Side conversation is shown there, and the address says so.
  const cardSide = conversationList.find(
    ({ id, scope }) => scope === "side" && id === card?.conversationId,
  )?.id;
  const push =
    decision?.startsWith("routine:") ||
    (card &&
      card.conversationId !== mainId &&
      !cardSide &&
      !outsideConversations.some((outside) => outside.id === card.conversationId))
      ? decision
      : undefined;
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

  // The link of a card names no conversation, so the card's own stands here before the address says so.
  const requested = address.id ?? (decision ? cardSide : undefined);
  const { working, held } = useBotConversationActivity(controller.conversation, requested);
  const list = conversationList.length || !bot ? conversationList : [mainConversationSummary(bot)];
  const open = mainId
    ? openBotConversation(requested, { mainId, list: conversationList, held })
    : undefined;
  const [newId, setNewId] = useState(newConversationId);
  const changes = useBotConversationActions(controller.target, botId, controller.conversation, {
    online,
    list: conversationList,
    working,
  });
  // What was typed in a conversation goes with it, also when another device deleted it.
  useForgetDeletedBotDrafts(
    environmentId,
    botId,
    online && conversationList.length
      ? [...conversationList.map(({ id }) => id), requested]
      : undefined,
  );
  /** The conversation that the address named and the Bot does not have. */
  const [gone, setGone] = useState<string>();
  const missing = open?.kind === "gone" ? open.id : undefined;
  // The owner who deleted the conversation here needs no word that it is gone.
  if (missing !== undefined && missing !== gone && missing !== changes.deleted) setGone(missing);
  const go = useEffectEvent(address.go);
  useEffect(() => {
    if (missing !== undefined) go(undefined, "replace");
  }, [missing]);
  useEffect(() => {
    if (cardSide && decision) go(cardSide, "replace");
  }, [cardSide, decision]);

  let place: OwnerConversationPlace = { id: mainId, source: "bot" };
  if (open?.kind === "side") place = { id: open.id, source: "own" };
  else if (open?.kind === "new") place = { id: newId, source: "new" };
  const side = open?.kind === "side" ? open : undefined;
  // What this device keeps of the conversation, for when the computer is away.
  const kept =
    side && read?.source === "snapshot"
      ? read.snapshot.sideConversations.find(({ id }) => id === side.id)
      : undefined;
  const saved: BotConversationContent | undefined = kept && { items: kept.items, activeTurn: null };
  const owner = useOwnerConversation(controller.target, botId, controller.conversation, place, {
    online,
    newOperationId,
    // The Routine conversation marks itself. Main and a Side conversation advance only their own sequence.
    reading: !failure && !routine && !unresolved && (open?.kind === "main" || side !== undefined),
    saved,
    onOpened(id) {
      setNewId(newConversationId());
      address.go(id, "replace");
    },
  });

  const cardsOf = (conversationId: string) =>
    decisionCards.filter(
      (entry) =>
        entry.conversationId === conversationId ||
        (conversationId === mainId &&
          outsideConversations.some((outside) => outside.id === entry.conversationId)),
    );
  const waiting = new Set(
    list
      .filter(
        ({ id }) =>
          waitingAsks(cardsOf(id), id === mainId ? taskCards : [], {
            answering: working.includes(id),
          }).length > 0,
      )
      .map(({ id }) => id),
  );
  // `Start fresh` in Settings is about the conversation that is open beside it.
  const fresh = routine ? undefined : side?.id;
  const freshStart = freshStartOf(
    controller.startFresh,
    fresh === undefined
      ? controller.view
      : { activeTurn: owner.content?.activeTurn ?? null, decisionCards: cardsOf(fresh) },
    online,
    fresh,
  );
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
    mainCards: mainId ? cardsOf(mainId) : [],
    claimProposalUrl: routines.claimProposalUrl,
    invalidate: routines.invalidate,
    /** What stands in the place of the conversation when no Routine conversation does. */
    open,
    owner,
    /** The cards of the Side conversation that is open. */
    sideCards: side ? cardsOf(side.id) : [],
    freshStart,
    freshStartPlace: fresh === undefined ? ("main" as const) : ("side" as const),
    /** What the owner can do with a Side conversation now; nothing while the computer is away. */
    changes: changes.actions,
    /** The open conversation is archived, and the next message in it brings it back. */
    archived: side?.summary !== undefined && side.summary.archivedAt !== null,
    /** What the turn of the open Side conversation waits for, as long as the computer says so. */
    waits: online ? side?.summary?.waitingTurn : undefined,
    /** Which draft the message field holds: none names the one of the Main conversation. */
    draftOf: side?.id ?? (open?.kind === "new" ? NEW_BOT_CONVERSATION : undefined),
    list: botConversationListView(list, {
      openId: shown,
      waiting,
      working: new Set(working),
    }),
    /** Why the page shows the Main conversation and not the one that its address named. */
    goneNotice:
      gone !== undefined
        ? "The conversation in this link no longer exists. This is the Main conversation."
        : undefined,
    /** Goes to a conversation of the list; none is the Main conversation. */
    show(id: string | undefined) {
      setGone(undefined);
      setRoutine(undefined);
      address.go(id === mainId ? undefined : id);
    },
  };
}
