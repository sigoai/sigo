import type { BotConversationSummary } from "./conversation-list-schemas.ts";
import type { BotDecisionCardView } from "./tasks.ts";

/** What says where the cards of a Bot are. */
export interface BotCardPlaces {
  readonly bot: { readonly ownerConversationId: string } | undefined;
  readonly conversationList: readonly BotConversationSummary[];
  readonly outsideConversations: readonly { readonly id: string }[];
}

/**
 * The conversation of the list that asks a card (ADR-0116, design decision 0238): the one that the
 * card came from. The owner does not write in an Outside conversation, so Main asks its cards. None
 * is for a card of a Routine conversation, which is answered there and is in no list.
 */
export function conversationOfCard(
  { conversationId }: Pick<BotDecisionCardView, "conversationId">,
  { bot, conversationList, outsideConversations }: BotCardPlaces,
): string | undefined {
  const mainId = bot?.ownerConversationId;
  if (conversationId === mainId) return mainId;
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
