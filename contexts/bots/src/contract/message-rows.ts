// Where the messages of the owner stand in a conversation.
import type { ActiveBotTurn, BotConversationItem } from "./conversation-schemas.ts";
import type { OutgoingMessage, TurnProgress } from "./message-delivery.ts";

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
  { writes }: TurnProgress,
): { readonly above: readonly Row[]; readonly below: readonly Row[] } {
  const waits = (row: Row) => row.kind === "user_message" && row.waits === true;
  const last = rows.findLastIndex((row) => row.kind !== "outgoing" && !waits(row));
  const isNext = (row: Row, at: number) => waits(row) || at > last;
  const above = rows.filter((row, at) => !isNext(row, at));
  const below = rows.filter(isNext);
  return writes ? { above, below } : { above: [...above, ...below], below: [] };
}

/**
 * Whether the answer of the turn that runs is among the items already. A turn that stopped at a limit left what it had
 * written there, and starts again later: that is no answer of what runs now.
 */
export function isAnswered(
  items: readonly BotConversationItem[],
  turn: Pick<ActiveBotTurn, "turnId" | "startedAt">,
): boolean {
  return items.some(
    (item) =>
      item.kind === "assistant_message" &&
      item.turnId === turn.turnId &&
      item.createdAt >= turn.startedAt,
  );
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
