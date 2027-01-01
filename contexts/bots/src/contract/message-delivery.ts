// What became of a message of the owner, and what its line says (design decision 0272). Every client reads the same
// states and the same words. A state holds only what belongs to it, so that no client can mix two of them.
import { z } from "zod";

import { botAttachmentSchema, type BotAttachment } from "./attachments.ts";
import { messagesWithoutRoom } from "./conversation-cards.ts";
import { WAITS_FOR_ROOM_LINE } from "./conversation-copy.ts";
import type { ActiveBotTurn, BotConversationItem } from "./conversation-schemas.ts";
import { conversationIdSchema } from "./core-schemas.ts";
import type { BotDecisionCardView } from "./decision-card-schemas.ts";

/** The computer said no. Without an answer a message waits instead, and goes again by itself. */
const NOT_SENT_REASONS = [
  "bot_paused",
  "no_model",
  "files_gone",
  "conversation_gone",
  /** The computer no longer has the Bot. It was deleted, or it moved to another one. */
  "bot_gone",
  /** Another reason. */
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
  /** When its owner last said that they want it: wrote it, changed it, or answered that they still need it. */
  readonly wantedAt: number;
  readonly progress:
    /** It is not on the computer, and goes as soon as that can be reached. */
    | { readonly state: "waiting" }
    /** A try is under way. After the window that makes it is closed, this is the same as `unsure`. */
    | { readonly state: "sending"; readonly since: number }
    /** A try ended without an answer, so the message may have arrived. The computer is read before the next one. */
    | { readonly state: "unsure" }
    | { readonly state: "not_sent"; readonly why: NotSentReason }
    /** Its owner took it back, and can still undo that. */
    | { readonly state: "canceled" };
}

export const outgoingMessagesSchema: z.ZodType<readonly OutgoingMessage[]> = z.array(
  z.object({
    operationId: z.string().min(1).max(128),
    conversationId: conversationIdSchema,
    opensConversation: z.boolean(),
    text: z.string(),
    attachments: z.array(botAttachmentSchema),
    afterSeq: z.number().int().nonnegative(),
    wantedAt: z.number().int(),
    progress: z.discriminatedUnion("state", [
      z.object({ state: z.literal("waiting") }),
      z.object({ state: z.literal("sending"), since: z.number().int() }),
      z.object({ state: z.literal("unsure") }),
      z.object({ state: z.literal("not_sent"), why: z.enum(NOT_SENT_REASONS) }),
      z.object({ state: z.literal("canceled") }),
    ]),
  }),
);

/** The card of a turn whose model gave no answer to a message. It is told under that message and nowhere else. */
export type UnansweredCard = Extract<BotDecisionCardView, { readonly kind: "error" }>;

/** What a message waits for. */
export type MessageWait =
  /** It is offline, or it does not answer. */
  | { readonly kind: "computer" }
  /** This device is offline. */
  | { readonly kind: "connection" }
  /** The time of the Cloud computer is used up for today. */
  | { readonly kind: "cloud_time" }
  /** The conversation is full. Only the newest of several says so. */
  | { readonly kind: "room"; readonly newest: boolean }
  /** The answer that is being written. Only the newest of several says so. */
  | { readonly kind: "answer"; readonly newest: boolean };

/** `device`: on the device that wrote it. `nowhere`: that had no room, so the message is gone when Sigo closes. */
export type MessageKept = "device" | "nowhere" | "computer";

/** Six hours. From then a message is old enough to ask whether it is still wanted. */
export const STILL_WANTED_AFTER_MS = 21_600_000;
/** What a clock that is set right may jump back. */
const CLOCK_TOLERANCE_MS = 5 * 60 * 1000;

/** Whether its owner is asked before it goes. A clock that jumped back says nothing about the age, so that asks too. */
export function asksWhetherWanted(wantedAt: number, now: number): boolean {
  const age = now - wantedAt;
  return age >= STILL_WANTED_AFTER_MS || age < -CLOCK_TOLERANCE_MS;
}

export type MessageFailure =
  | { readonly kind: "not_sent"; readonly why: NotSentReason }
  /** The Bot had it. Another try answers this card and adds no message. */
  | { readonly kind: "no_answer"; readonly card: UnansweredCard };

export type BotMessageDelivery =
  | {
      readonly state: "waiting";
      readonly for: MessageWait;
      readonly kept: MessageKept;
      /** It is certain that the Bot does not have it, so it can be changed and taken back. */
      readonly changeable: boolean;
    }
  | { readonly state: "canceled" }
  /** The computer has it. */
  | { readonly state: "delivered" }
  /** The model took it into the work it is at, and has written nothing since. */
  | { readonly state: "seen" }
  | { readonly state: "answered" }
  | { readonly state: "failed"; readonly failure: MessageFailure };

/** What became of a message that this device keeps. */
export function outgoingDelivery(
  { progress }: OutgoingMessage,
  place: { readonly for: MessageWait; readonly saved: boolean },
): BotMessageDelivery {
  switch (progress.state) {
    case "canceled":
      return { state: "canceled" };
    case "not_sent":
      return { state: "failed", failure: { kind: "not_sent", why: progress.why } };
    default:
      return {
        state: "waiting",
        for: place.for,
        kept: place.saved ? "device" : "nowhere",
        changeable: progress.state === "waiting",
      };
  }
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
  /** It is one of the `WaitingMessages`, so its owner can change it and take it back. */
  changeable = false,
  activeTurn?: ActiveBotTurn | null,
): BotMessageDelivery {
  if (message.waits === true && isWriting(activeTurn)) {
    const waiting = items.filter((item) => item.kind === "user_message" && item.waits === true);
    return {
      state: "waiting",
      for: { kind: "answer", newest: waiting.at(-1)?.id === message.id },
      kept: "computer",
      changeable,
    };
  }
  // Under the newest one only, like the line of those that wait.
  const seen = activeTurn?.parts.find((part) => part.kind === "seen")?.messageIds;
  if (seen?.at(-1) === message.id) return { state: "seen" };
  const known = [...cards];
  const noRoom = messagesWithoutRoom(items, known);
  if (noRoom.includes(message.id))
    return {
      state: "waiting",
      for: { kind: "room", newest: message.id === noRoom.at(-1) },
      kept: "computer",
      changeable,
    };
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

export type MessageAction = "try_again" | "use_another_model" | "edit" | "cancel" | "undo";

export const MESSAGE_ACTIONS: Readonly<Record<MessageAction, string>> = {
  try_again: "Try again",
  use_another_model: "Use another model",
  edit: "Edit",
  cancel: "Cancel",
  undo: "Undo",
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
  /** Unset while all goes well, and while the newest message that waits says it for all. */
  readonly line?: MessageLine;
  /** What can be done with it while it waits: beside it when it has no line, and in its menu on a phone. */
  readonly change?: readonly MessageAction[];
  /** Its words are in the message field. */
  readonly editing?: true;
  /** Only the line is left of it. */
  readonly canceled?: true;
}

/** Where a message that waits has its words: under it, under a later one, or in the message field. */
export type WaitingPlace = "line" | "beside" | "editing";

/** The device as its owner calls it, such as `this iPhone`, `this Mac` or `this browser`. */
export function keptOn(device: string): string {
  return `${device === "this browser" ? "in" : "on"} ${device}`;
}

/** What a message waits for, as it is called in a sentence. */
export function waitedFor(wait: MessageWait, computerName: string): string {
  switch (wait.kind) {
    case "computer":
      return computerName === "This computer" ? "this computer" : computerName;
    case "connection":
      return "a connection";
    case "cloud_time":
      return "the Cloud computer";
    case "room":
      return "room in this conversation";
    case "answer":
      return "the answer before it";
  }
}

function keptWords(
  kept: MessageKept,
  { device, sentWhileOpen }: { readonly device: string; readonly sentWhileOpen: string },
): string {
  switch (kept) {
    case "computer":
      return "";
    case "device":
      // Neither a phone nor a closed browser sends it reliably in the background, so the line says when it goes.
      return ` Kept ${keptOn(device)} and sent while ${sentWhileOpen} is open.`;
    case "nowhere":
      return ` There is no room to keep it ${keptOn(device)}, so leave ${sentWhileOpen} open.`;
  }
}

/** What stands above the message field while nothing waits yet. `files`: some are in the field, and those need the computer. */
export function beforeItWaits(
  wait: MessageWait,
  {
    computerName,
    device,
    files,
  }: { readonly computerName: string; readonly device: string; readonly files: boolean },
): string {
  const what =
    wait.kind === "connection" ? "There is no connection." : `${computerName} is offline.`;
  return files
    ? `${what} Images and files can be sent when it is back.`
    : `${what} What you send waits ${keptOn(device)}.`;
}

/** What signing out does to the messages that this device keeps. Undefined when there are none. */
export function signOutDeletes(count: number, device: string): string | undefined {
  if (count === 0) return undefined;
  return count === 1
    ? `1 message that waits ${keptOn(device)} is deleted.`
    : `${count} messages that wait ${keptOn(device)} are deleted.`;
}

/** The question before old messages are answered after all. */
export interface StillWanted {
  readonly title: string;
  readonly text: string;
  readonly cancel: string;
  readonly answer: string;
}

function longTime(ms: number): string {
  const hours = Math.floor(ms / 3_600_000);
  return hours < 48 ? `${hours} hours` : `${Math.floor(hours / 24)} days`;
}

/** `waited` is unset when the clock of the device does not tell. */
export function stillWantedWords(
  count: number,
  waited: number | undefined,
  what: string,
): StillWanted {
  const time = waited === undefined ? "" : `${longTime(waited)} `;
  return count === 1
    ? {
        title: "Do you still need this answered?",
        text: `Your message waited ${time}for ${what}, which is back now.`,
        cancel: "Cancel message",
        answer: "Answer it",
      }
    : {
        title: `Do you still need these ${count} answered?`,
        text: `Your messages waited ${time && `up to ${time}`}for ${what}, which is back now.`,
        cancel: "Cancel all",
        answer: "Answer them",
      };
}

/** What can be done with a message that the Bot does not have. */
const CHANGE: readonly MessageAction[] = ["edit", "cancel"];

/** From when a message that the computer did not answer is said to wait. */
export const MESSAGE_WAITS_AFTER_MS = 3000;

function notSentWords(why: NotSentReason, computerName: string, botName: string): string {
  const computer = computerName.charAt(0).toUpperCase() + computerName.slice(1);
  switch (why) {
    case "bot_paused":
      return `${botName} is paused.`;
    case "no_model":
      return `${botName} has no model that is ready.`;
    case "files_gone":
      return `${computer} no longer has its files.`;
    case "conversation_gone":
      return "This conversation was deleted.";
    case "bot_gone":
      return `${botName} is no longer on ${computerName}.`;
    case "refused":
      return `${computer} could not save it.`;
  }
}

function notSentActions(why: NotSentReason, online: boolean): readonly MessageAction[] {
  const again = online && !["files_gone", "conversation_gone", "bot_gone"].includes(why);
  return [...(again ? (["try_again"] as const) : []), ...CHANGE];
}

export function messageLook(
  delivery: BotMessageDelivery,
  {
    botName,
    computerName,
    online,
    answering = false,
    late,
    shows = "line",
    device,
    sentWhileOpen = "Sigo",
  }: {
    readonly botName: string;
    readonly computerName: string;
    /** The computer answers, so a try can reach it. */
    readonly online: boolean;
    /** The Bot answers another message in this conversation, so the model is asked again only after that. */
    readonly answering?: boolean;
    /** It waits for longer than `MESSAGE_WAITS_AFTER_MS`. */
    readonly late: boolean;
    readonly shows?: WaitingPlace | undefined;
    /** As in `this iPhone`. */
    readonly device: string;
    /** What has to be open for it to go, when that is not any page of Sigo. */
    readonly sentWhileOpen?: string | undefined;
  },
): MessageLook {
  switch (delivery.state) {
    case "delivered":
    case "answered":
      return { filled: true };
    case "seen":
      return { filled: true, line: { text: "Seen", actions: [] } };
    case "canceled":
      return { filled: false, canceled: true, line: { text: "Canceled", actions: ["undo"] } };
    case "waiting": {
      // The computer itself says that it waits there. Without its word it may only be slow.
      if (!late && delivery.kept !== "computer") return { filled: true };
      if (shows === "editing") return { filled: false, editing: true };
      const change = delivery.changeable ? CHANGE : [];
      const { for: wait, kept } = delivery;
      if (shows === "beside" || ("newest" in wait && !wait.newest))
        return { filled: false, change };
      if (wait.kind === "answer")
        return {
          filled: false,
          change,
          line: { text: `${botName} answers this next`, actions: change },
        };
      // The card of a full conversation has the ways on.
      const text =
        wait.kind === "room"
          ? WAITS_FOR_ROOM_LINE
          : `Waits for ${waitedFor(wait, computerName)}.${keptWords(kept, { device, sentWhileOpen })}`;
      return { filled: false, change, line: { text, actions: change } };
    }
    case "failed": {
      const { failure } = delivery;
      if (failure.kind === "not_sent" && shows === "editing")
        return { filled: false, editing: true };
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
