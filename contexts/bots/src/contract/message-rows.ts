// Where the messages of the owner stand in a conversation.
import { toldActivity } from "./bot-helpers.ts";
import type { BotConversationItem, OwnerMessageItem } from "./conversation-schemas.ts";
import type { BotDecisionCardView } from "./decision-card-schemas.ts";
import { isToldByMessage, type OutgoingMessage, type TurnProgress } from "./message-delivery.ts";
import { isStoppedReply, withdrawnText } from "./reply-view.ts";

export interface OutgoingRow {
  readonly kind: "outgoing";
  /** The key of the message before and after it arrived, so that its bubble stays. */
  readonly id: string;
  readonly message: OutgoingMessage;
}

/**
 * Puts what has only a time, such as the report of a Routine, among the items of a conversation. Those keep the order
 * of the computer: a message that waited for an answer stands below it, although it was sent before.
 */
export function withTimed<
  Item extends { readonly createdAt: number },
  Row extends { readonly createdAt: number },
>(items: readonly Item[], timed: readonly Row[]): readonly (Item | Row)[] {
  const placed: (Item | Row)[] = [...items];
  for (const row of [...timed].sort((a, b) => a.createdAt - b.createdAt)) {
    const before = placed.map(({ createdAt }) => createdAt <= row.createdAt).lastIndexOf(true);
    placed.splice(before + 1, 0, row);
  }
  return placed;
}

/**
 * Splits the rows where the answer that is being written stands: what is answered after it comes below. A message that
 * waits stands last in any case, because it gets its place only when its turn starts.
 */
export function aroundAnswer<
  Row extends BotConversationItem | OutgoingRow | { readonly kind: "report" },
>(
  rows: readonly Row[],
  { answers }: TurnProgress,
): { readonly above: readonly Row[]; readonly below: readonly Row[] } {
  const waits = (row: Row) => row.kind === "user_message" && row.waits === true;
  const last = rows.findLastIndex((row) => row.kind !== "outgoing" && !waits(row));
  const isNext = (row: Row, at: number) => waits(row) || at > last;
  const above = rows.filter((row, at) => !isNext(row, at));
  const below = rows.filter(isNext);
  return answers ? { above, below } : { above: [...above, ...below], below: [] };
}

/** The same for what this device wrote and for what the computer has of it. */
export function messageKey(item: BotConversationItem): string {
  const said = item.kind === "user_message" || item.kind === "canceled_message";
  return (said ? item.operationId : undefined) ?? item.id;
}

/** Puts each message where it was written: above everything that came later. */
export function withOutgoing<Row extends object>(
  rows: readonly Row[],
  outgoing: readonly OutgoingMessage[],
): readonly (Row | OutgoingRow)[] {
  const placed: (Row | OutgoingRow)[] = [...rows];
  for (const message of outgoing) {
    const row: OutgoingRow = { kind: "outgoing", id: message.operationId, message };
    const later = placed.findIndex(
      (each) => "seq" in each && typeof each.seq === "number" && each.seq > message.afterSeq,
    );
    placed.splice(later < 0 ? placed.length : later, 0, row);
  }
  return placed;
}

const isInstruction = (item: OwnerMessageItem, routineTurn: string | undefined): boolean =>
  item.turnId === routineTurn && !item.steered && !item.replyToCardId;

/**
 * The cards that the conversation of a Routine shows. A message or an answer there can say itself what became of it,
 * but the instructions have no row, so a card says that the Routine got no answer.
 */
export function routineCards(
  cards: readonly BotDecisionCardView[],
  items: readonly BotConversationItem[],
  routineTurn: string,
): readonly BotDecisionCardView[] {
  return cards.filter((card) => {
    if (card.kind !== "error" || !isToldByMessage(card)) return true;
    const { retryItemId, turnId } = card.payload;
    return !items.some(
      (item) =>
        (item.kind === "user_message" &&
          item.id === retryItemId &&
          !isInstruction(item, routineTurn)) ||
        (item.kind === "assistant_message" && item.turnId === turnId && withdrawnText(item) !== ""),
    );
  });
}

/** The items of a conversation that have a row of their own, on every client. */
export function timelineItems(
  items: readonly BotConversationItem[],
  {
    cards,
    isCanceled,
    routineTurn,
  }: {
    /** In the conversation of a Routine: `routineCards`. */
    readonly cards: Iterable<BotDecisionCardView>;
    /** The message was canceled here a moment ago, so its row says so and has `Undo`. */
    readonly isCanceled: (key: string) => boolean;
    /**
     * In the conversation of a Routine: the turn that the Routine began. Its instructions are no message, and what it
     * asks stands in the text, because no card stands at the bottom there.
     */
    readonly routineTurn?: string | undefined;
  },
): readonly BotConversationItem[] {
  const byId = new Map([...cards].map((card) => [card.id, card]));
  return items.filter((item, index) => {
    // It stands under the answer.
    if (isStoppedReply(items[index - 1], item)) return false;
    if (item.kind === "canceled_message" && !isCanceled(messageKey(item))) return false;
    if (item.kind === "user_message" || item.kind === "canceled_message")
      return !isInstruction(item, routineTurn);
    if (item.kind === "activity_summary") {
      const { steps, remembered } = toldActivity(item.entries);
      // A Routine that has nothing to report still says what it changed in Memory.
      return remembered.length > 0 || (steps.length > 0 && routineTurn === undefined);
    }
    if (item.kind !== "decision_card") return true;
    const card = byId.get(item.cardId);
    if (!card) return false;
    if (routineTurn !== undefined) return true;
    // What waits stands in the card at the bottom; in the text it only leaves its line.
    return !isToldByMessage(card) && (card.status !== "pending" || card.kind === "delivery");
  });
}
