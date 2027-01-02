// What became of a message of the owner, and what its line says (design decision 0272). Every client reads the same
// states and the same words. A state holds only what belongs to it, so that no client can mix two of them.
import { z } from "zod";

import { botAttachmentSchema, type BotAttachment } from "./attachments.ts";
import { messagesWithoutRoom } from "./conversation-cards.ts";
import { WAITS_FOR_ROOM_LINE } from "./conversation-copy.ts";
import type {
  ActiveBotTurn,
  BotConversationItem,
  OwnerMessageItem,
} from "./conversation-schemas.ts";
import { conversationIdSchema } from "./core-schemas.ts";
import type { BotDecisionCardView } from "./decision-card-schemas.ts";
import {
  CODING_PLAN_NAMES,
  limitedPlan,
  waitReasonWords,
  type WaitReason,
} from "./message-waits.ts";
import { turnWaitWords, type BusyConversations } from "./turn-wait.ts";
import type { WaitingMessage } from "./waiting-messages.ts";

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
  /** The conversation is full. */
  | { readonly kind: "room" }
  /** The answer that is being written. Only the newest of several says so. */
  | { readonly kind: "answer"; readonly newest: boolean }
  /** The Bot answers in as many other conversations as it can at once. */
  | ({ readonly kind: "turn" } & BusyConversations)
  /** The computer has it, and no model can answer it now. */
  | WaitReason;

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
      /** The Bot worked on it before it had to wait, so its words stay, and `Cancel` stops the work. */
      readonly begun?: boolean | undefined;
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

/** The withdrawn answer says itself that it does not count, so the message above it does not say it again. */
function hasWithdrawnAnswer({ payload }: UnansweredCard, items: readonly BotConversationItem[]) {
  return items.some(
    (item) =>
      item.kind === "assistant_message" &&
      item.turnId === payload.turnId &&
      item.parts.some(({ kind }) => kind === "withdrawn"),
  );
}

/** What the turn that runs says about the messages that came during it. */
export interface TurnProgress {
  /** A part of its answer stands there already. What is answered later comes below it. */
  readonly answers: boolean;
  /** It writes now. What comes meanwhile is answered after it, and while a tool runs it can still go into the work. */
  readonly writes: boolean;
  /** The messages that the model took in since it wrote last. */
  readonly seen: readonly string[];
}

const NONE: readonly string[] = [];

export function turnProgress(turn: ActiveBotTurn | null | undefined): TurnProgress {
  const parts = turn?.parts ?? [];
  const answers = parts.some((part) => part.kind === "text" && part.text !== "");
  const status = parts.find((part) => part.kind === "status")?.status;
  return {
    answers,
    writes: answers && status !== "tool",
    seen: parts.find((part) => part.kind === "seen")?.messageIds ?? NONE,
  };
}

/** What became of a message that the computer has. `items` are those of its conversation. */
export function messageDelivery(
  message: OwnerMessageItem,
  items: readonly BotConversationItem[],
  cards: Iterable<BotDecisionCardView>,
  /** What is known of it among the `WaitingMessages`. */
  waiting?: WaitingMessage,
  { writes, seen }: TurnProgress = turnProgress(undefined),
): BotMessageDelivery {
  if (message.kind === "canceled_message") return { state: "canceled" };
  const reason = waiting?.for?.kind === "answer" ? undefined : waiting?.for;
  if (reason)
    return {
      state: "waiting",
      for: reason,
      kept: "computer",
      changeable: !waiting?.isRead,
      begun: waiting?.begun,
    };
  if (message.waits === true && writes) {
    const next = items.filter((item) => item.kind === "user_message" && item.waits === true);
    return {
      state: "waiting",
      for: { kind: "answer", newest: next.at(-1)?.id === message.id },
      kept: "computer",
      changeable: waiting !== undefined,
    };
  }
  // Under the newest one only, like the line of those that wait.
  if (seen.at(-1) === message.id) return { state: "seen" };
  const known = [...cards];
  if (messagesWithoutRoom(items, known).includes(message.id))
    return { state: "waiting", for: { kind: "room" }, kept: "computer", changeable: false };
  for (const card of known)
    if (
      card.kind === "error" &&
      card.status === "pending" &&
      unansweredMessage(card) === message.id
    )
      return hasWithdrawnAnswer(card, items)
        ? { state: "delivered" }
        : { state: "failed", failure: { kind: "no_answer", card } };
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

/** What a message waits for, after `waited for`. What comes back by itself says that it is there again. */
export function waitedFor(wait: MessageWait, computerName: string): string {
  const back = ", which is back now";
  switch (wait.kind) {
    case "limit":
      return limitedPlan(wait) + back;
    case "sign_in":
      return `you to sign in to ${CODING_PLAN_NAMES[wait.codingPlan]}`;
    case "not_installed":
    case "no_model":
    case "key_rejected":
    case "no_credit":
      return "a model";
    case "paused":
      return "you to resume the Bot";
    case "room":
      return "room in this conversation";
    case "answer":
      return "the answer before it";
    case "turn":
      return "its turn";
    case "computer":
    case "connection":
    case "cloud_time":
      return keptFor(wait, computerName) + back;
  }
}

/** What keeps a message on a device. */
function keptFor(
  wait: Extract<MessageWait, { readonly kind: "computer" | "connection" | "cloud_time" }>,
  computerName: string,
): string {
  switch (wait.kind) {
    case "computer":
      return computerName === "This computer" ? "this computer" : computerName;
    case "connection":
      return "a connection";
    case "cloud_time":
      return "the Cloud computer";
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

function waitWords(
  wait: MessageWait,
  {
    botName,
    computerName,
    kept,
    ...place
  }: {
    readonly botName: string;
    readonly computerName: string;
    readonly kept: MessageKept;
    readonly device: string;
    readonly sentWhileOpen: string;
  },
): string {
  switch (wait.kind) {
    case "computer":
    case "connection":
    case "cloud_time":
      return `Waits for ${keptFor(wait, computerName)}.${keptWords(kept, place)}`;
    case "room":
      return WAITS_FOR_ROOM_LINE;
    case "answer":
      return `${botName} answers this next`;
    case "turn":
      return turnWaitWords(wait, botName);
    default:
      return waitReasonWords(wait, botName, Date.now());
  }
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
      // While it is changed it does not go into the work of the Bot.
      return shows === "editing" ? { filled: false, editing: true } : { filled: true };
    case "seen":
      return { filled: true, line: { text: "Seen", actions: [] } };
    case "canceled":
      return { filled: false, canceled: true, line: { text: "Canceled", actions: ["undo"] } };
    case "waiting": {
      // The computer itself says that it waits there. Without its word it may only be slow.
      if (!late && delivery.kept !== "computer") return { filled: true };
      if (shows === "editing") return { filled: false, editing: true };
      const { for: wait, kept, begun = false } = delivery;
      // What the computer keeps is changed there.
      const can = delivery.changeable && (online || kept !== "computer");
      const change = can ? (begun ? (["cancel"] as const) : CHANGE) : [];
      // What the Bot worked on is with it, and only goes on later.
      if (shows === "beside" || (wait.kind === "answer" && !wait.newest))
        return { filled: begun, change };
      // Another model answers at once. What else a message waits for has a card with the ways on.
      const actions = wait.kind === "limit" ? (["use_another_model", ...change] as const) : change;
      const line = {
        text: waitWords(wait, { botName, computerName, kept, device, sentWhileOpen }),
      };
      return { filled: begun, change, line: { ...line, actions: online ? actions : change } };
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
