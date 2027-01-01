import type { BotConversationSummary } from "./conversation-list-schemas.ts";
import type { BotConversationItem } from "./conversation-schemas.ts";
import type { BotDecisionCardView } from "./tasks.ts";

/** What says where the cards of a Bot are. */
export interface BotCardPlaces {
  readonly bot: { readonly ownerConversationId: string } | undefined;
  readonly conversationList: readonly BotConversationSummary[];
  readonly outsideConversations: readonly { readonly id: string }[];
}

/**
 * The conversation of the list that asks a card (ADR-0116, design decision 0238): the one that the
 * card came from. The owner does not write in an Outside conversation, and the conversation of a Task is
 * in no list, so Main asks their cards. None
 * is for a card of a Routine conversation, which is answered there and is in no list.
 */
export function conversationOfCard(
  {
    conversationId,
    inTaskConversation,
  }: Pick<BotDecisionCardView, "conversationId" | "inTaskConversation">,
  { bot, conversationList, outsideConversations }: BotCardPlaces,
): string | undefined {
  const mainId = bot?.ownerConversationId;
  if (conversationId === mainId || inTaskConversation) return mainId;
  if (conversationList.some(({ id, scope }) => scope === "side" && id === conversationId))
    return conversationId;
  return outsideConversations.some(({ id }) => id === conversationId) ? mainId : undefined;
}

/** The cards that Main or a Side conversation asks. */
export function cardsOfConversation(
  conversationId: string | undefined,
  view: BotCardPlaces & { readonly decisionCards: readonly BotDecisionCardView[] },
): readonly BotDecisionCardView[] {
  if (conversationId === undefined) return [];
  return view.decisionCards.filter((card) => conversationOfCard(card, view) === conversationId);
}

/**
 * The conversation of the list that shows a Local Task: the one in which the owner asked for it. Main shows
 * the ones that were asked for elsewhere, or in a conversation that is archived or gone.
 */
export function conversationOfTask(
  { askedIn }: { readonly askedIn?: string | undefined },
  { bot, conversationList }: Pick<BotCardPlaces, "bot" | "conversationList">,
): string | undefined {
  const side = conversationList.some(
    ({ id, scope, archivedAt }) => scope === "side" && id === askedIn && archivedAt === null,
  );
  return side ? askedIn : bot?.ownerConversationId;
}

/** The part of a Bot's work that the conversation `here` shows. */
export function workOfConversation<Card extends { readonly task: { readonly askedIn?: string } }>(
  here: string | undefined,
  work: {
    readonly tasks: readonly { readonly id: string; readonly askedIn?: string }[] | undefined;
    readonly cards: readonly Card[];
  },
  view: Pick<BotCardPlaces, "bot" | "conversationList">,
): { readonly cards: readonly Card[]; readonly taskIds: ReadonlySet<string> } {
  const isHere = (task: { readonly askedIn?: string }) =>
    here !== undefined && conversationOfTask(task, view) === here;
  return {
    cards: work.cards.filter(({ task }) => isHere(task)),
    taskIds: new Set(work.tasks?.filter(isHere).map(({ id }) => id)),
  };
}

/** The messages of a full conversation that wait for room in it, the newest last (design decision 0272). */
export function messagesWithoutRoom(
  items: readonly BotConversationItem[],
  cards: Iterable<BotDecisionCardView>,
): readonly string[] {
  const waiting = new Set(
    [...cards].map((card) =>
      card.status === "pending" && card.kind === "error" && card.payload.cause === "context_full"
        ? card.payload.retryItemId
        : undefined,
    ),
  );
  return items.flatMap(({ id }) => (waiting.has(id) ? [id] : []));
}
