// What became of a message of the owner, and what its line says (design decision 0272). Every client reads the same
// states and the same words. A state holds only what belongs to it, so that no client can mix two of them.
import { z } from "zod";

import { botAttachmentSchema, type BotAttachment } from "./attachments.ts";
import { messagesWithoutRoom } from "./conversation-cards.ts";
import { WAITS_FOR_ROOM_LINE } from "./conversation-copy.ts";
import type { ActiveBotTurn, BotConversationItem } from "./conversation-schemas.ts";
import { conversationIdSchema } from "./core-schemas.ts";
import type { BotDecisionCardView } from "./decision-card-schemas.ts";

const NOT_SENT_REASONS = [
  /** The request ended without an answer, so the message may have arrived all the same. */
  "no_reply",
  /** There was no answer, and the computer was read since: the message is not there. */
  "not_arrived",
  "bot_paused",
  "no_model",
  "files_gone",
  "conversation_gone",
  /** The computer said no for another reason. */
  "refused",
] as const;
export type NotSentReason = (typeof NOT_SENT_REASONS)[number];

/**
 * A message that this device wrote and that the computer has not confirmed. The device keeps it until then. Each try
 * sends the same `operationId`, so the computer stores one message however often it is tried.
 */
export interface OutgoingMessage {
  readonly operationId: string;
  readonly conversationId: string;
  /** It is the first message of a Side conversation, which is stored together with it. */
  readonly opensConversation: boolean;
  readonly text: string;
  /** They wait on the computer already. */
  readonly attachments: readonly BotAttachment[];
  /** The last item that was there when it was written: it stands below that one. */
  readonly afterSeq: number;
  readonly progress:
    | { readonly state: "sending"; readonly since: number }
    | { readonly state: "not_sent"; readonly why: NotSentReason };
}

export const outgoingMessagesSchema: z.ZodType<readonly OutgoingMessage[]> = z.array(
  z.object({
    operationId: z.string().min(1).max(128),
    conversationId: conversationIdSchema,
    opensConversation: z.boolean(),
    text: z.string(),
    attachments: z.array(botAttachmentSchema),
    afterSeq: z.number().int().nonnegative(),
    progress: z.discriminatedUnion("state", [
      z.object({ state: z.literal("sending"), since: z.number().int() }),
      z.object({ state: z.literal("not_sent"), why: z.enum(NOT_SENT_REASONS) }),
    ]),
  }),
);

/** The card of a turn whose model gave no answer to a message. It is told under that message and nowhere else. */
export type UnansweredCard = Extract<BotDecisionCardView, { readonly kind: "error" }>;

/** What a message waits for. */
export type MessageWait =
  /** The computer has not answered since then. */
  | { readonly kind: "computer"; readonly since: number }
  /** The conversation is full. Only the newest of several says so. */
  | { readonly kind: "room"; readonly newest: boolean }
  /** The answer that is being written. Only the newest of several says so. */
  | { readonly kind: "answer"; readonly newest: boolean };

export type MessageFailure =
  | { readonly kind: "not_sent"; readonly why: NotSentReason }
  /** The Bot had it. Another try answers this card and adds no message. */
  | { readonly kind: "no_answer"; readonly card: UnansweredCard };

export type BotMessageDelivery =
  | { readonly state: "waiting"; readonly for: MessageWait }
  /** The computer has it. */
  | { readonly state: "delivered" }
  /** The model took it into the work it is at, and has written nothing since. */
  | { readonly state: "seen" }
  | { readonly state: "answered" }
  | { readonly state: "failed"; readonly failure: MessageFailure };

export function outgoingDelivery({ progress }: OutgoingMessage): BotMessageDelivery {
  return progress.state === "sending"
    ? { state: "waiting", for: { kind: "computer", since: progress.since } }
    : { state: "failed", failure: { kind: "not_sent", why: progress.why } };
}

/** The message that the model left without an answer. A turn cut off by a restart is a decision, and keeps its card. */
function unansweredMessage(card: BotDecisionCardView): string | undefined {
  return card.kind === "error" && card.payload.cause === "model"
    ? card.payload.retryItemId
    : undefined;
}

/** Whether a message says what this card is about, so that no card does. */
export function isToldByMessage(card: BotDecisionCardView): boolean {
  return (
    unansweredMessage(card) !== undefined &&
    (card.status === "pending" || (card.kind === "error" && card.answer?.decision === "retry"))
  );
}

/** Whether an answer is being written in the turn. What comes now is answered after it. */
function isWriting(turn: ActiveBotTurn | null | undefined): boolean {
  return turn?.parts.some((part) => part.kind === "text" && part.text !== "") === true;
}

/** What became of a message that the computer has. `items` are those of its conversation. */
export function messageDelivery(
  message: Extract<BotConversationItem, { readonly kind: "user_message" }>,
  items: readonly BotConversationItem[],
  cards: Iterable<BotDecisionCardView>,
  activeTurn?: ActiveBotTurn | null,
): BotMessageDelivery {
  if (message.waits === true && isWriting(activeTurn)) {
    const waiting = items.filter((item) => item.kind === "user_message" && item.waits === true);
    return {
      state: "waiting",
      for: { kind: "answer", newest: waiting.at(-1)?.id === message.id },
    };
  }
  // Under the newest one only, like the line of those that wait.
  const seen = activeTurn?.parts.find((part) => part.kind === "seen")?.messageIds;
  if (seen?.at(-1) === message.id) return { state: "seen" };
  const known = [...cards];
  const noRoom = messagesWithoutRoom(items, known);
  if (noRoom.includes(message.id))
    return { state: "waiting", for: { kind: "room", newest: message.id === noRoom.at(-1) } };
  for (const card of known)
    if (
      card.kind === "error" &&
      card.status === "pending" &&
      unansweredMessage(card) === message.id
    )
      return { state: "failed", failure: { kind: "no_answer", card } };
  const answered = items.some(
    ({ kind, seq, ...item }) =>
      kind === "assistant_message" &&
      seq > message.seq &&
      "turnId" in item &&
      item.turnId === message.turnId,
  );
  return { state: answered ? "answered" : "delivered" };
}

export type MessageAction = "try_again" | "use_another_model" | "edit" | "cancel";

export const MESSAGE_ACTIONS: Readonly<Record<MessageAction, string>> = {
  try_again: "Try again",
  use_another_model: "Use another model",
  edit: "Edit",
  cancel: "Cancel",
};

export interface MessageLine {
  /** In the color of an error. */
  readonly problem?: "Not sent." | "No answer.";
  readonly text: string;
  readonly actions: readonly MessageAction[];
}

export interface MessageLook {
  /** The Bot has it, or it is on its way for a moment. Otherwise the bubble is outlined. */
  readonly filled: boolean;
  /** Unset while all goes well. */
  readonly line?: MessageLine;
}

/** From when a message that the computer did not answer is said to wait. */
export const MESSAGE_WAITS_AFTER_MS = 3000;

function notSentWords(why: NotSentReason, computerName: string, botName: string): string {
  const computer = computerName.charAt(0).toUpperCase() + computerName.slice(1);
  switch (why) {
    case "no_reply":
    case "not_arrived":
      return `${computer} did not reply.`;
    case "bot_paused":
      return `${botName} is paused.`;
    case "no_model":
      return `${botName} has no model that is ready.`;
    case "files_gone":
      return `${computer} no longer has its files.`;
    case "conversation_gone":
      return "This conversation was deleted.";
    case "refused":
      return `${computer} could not save it.`;
  }
}

function notSentActions(why: NotSentReason, online: boolean): readonly MessageAction[] {
  // It may be there, so it can only go again as the same message: other words would be a second one.
  if (why === "no_reply") return online ? ["try_again"] : [];
  const again = online && why !== "files_gone" && why !== "conversation_gone";
  return [...(again ? (["try_again"] as const) : []), "edit", "cancel"];
}

export function messageLook(
  delivery: BotMessageDelivery,
  {
    botName,
    computerName,
    online,
    answering = false,
    late,
  }: {
    readonly botName: string;
    readonly computerName: string;
    /** The computer answers, so a try can reach it. */
    readonly online: boolean;
    /** The Bot answers another message in this conversation, so the model is asked again only after that. */
    readonly answering?: boolean;
    /** It waits for longer than `MESSAGE_WAITS_AFTER_MS`. */
    readonly late: boolean;
  },
): MessageLook {
  switch (delivery.state) {
    case "delivered":
    case "answered":
      return { filled: true };
    case "seen":
      return { filled: true, line: { text: "Seen", actions: [] } };
    case "waiting":
      // It cannot be changed or canceled yet, so the line does not offer it (SIGO-1582).
      if (delivery.for.kind === "answer")
        return delivery.for.newest
          ? { filled: false, line: { text: `${botName} answers this next`, actions: [] } }
          : { filled: false };
      // The card at the bottom has the ways on. `Edit` and `Cancel` come with SIGO-1582.
      if (delivery.for.kind === "room")
        return {
          filled: false,
          ...(delivery.for.newest && { line: { text: WAITS_FOR_ROOM_LINE, actions: [] } }),
        };
      // Nothing sends it again by itself yet, so the line neither says where it is kept nor offers to change it (SIGO-1583).
      return late
        ? { filled: false, line: { text: `Waits for ${computerName}.`, actions: [] } }
        : { filled: true };
    case "failed": {
      const { failure } = delivery;
      if (failure.kind === "not_sent")
        return {
          filled: false,
          line: {
            problem: "Not sent.",
            text: notSentWords(failure.why, computerName, botName),
            actions: notSentActions(failure.why, online),
          },
        };
      return {
        filled: true,
        line: {
          problem: "No answer.",
          text: failure.card.payload.summary,
          actions: online
            ? [...(answering ? [] : (["try_again"] as const)), "use_another_model"]
            : [],
        },
      };
    }
  }
}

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
  activeTurn: ActiveBotTurn | null,
): { readonly above: readonly Row[]; readonly below: readonly Row[] } {
  const waits = (row: Row) => row.kind === "user_message" && row.waits === true;
  const last = rows.findLastIndex((row) => row.kind !== "outgoing" && !waits(row));
  const isNext = (row: Row, at: number) => waits(row) || at > last;
  const above = rows.filter((row, at) => !isNext(row, at));
  const below = rows.filter(isNext);
  return isWriting(activeTurn) ? { above, below } : { above: [...above, ...below], below: [] };
}

/** The same for what this device wrote and for what the computer has of it. */
export function messageKey(item: BotConversationItem): string {
  return (item.kind === "user_message" ? item.operationId : undefined) ?? item.id;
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
