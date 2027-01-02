import { useStore } from "@sigo/state/react";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useEffectEvent, useState } from "react";

import type { BotConversationContent, MessageOutcome, OutgoingMessages } from "../client.ts";
import { isUnderWay } from "../client/outgoing-messages.ts";
import {
  asksWhetherWanted,
  MESSAGE_WAITS_AFTER_MS,
  messageKey,
  outgoingDelivery,
  type BotConversationItem,
  type BotMessageDelivery,
  type BotMessageInput,
  type MessageAction,
  type MessageWait,
  type OwnerMessageItem,
  type OutgoingMessage,
  type UnansweredCard,
  type WaitingMessage,
  type WaitingMessages,
  type WaitingOutcome,
} from "../contract.ts";
import type { BotActionTarget } from "./bot-actions.ts";
import { deliverOutgoing, operationOf, useOutgoingDelivery } from "./outgoing-delivery.ts";

const now = () => Date.now();

export interface OutgoingConversation {
  /** What this device wrote here and the computer has not shown yet, in the order it was written. */
  readonly messages: readonly OutgoingMessage[];
  readonly deliveryOf: (message: OutgoingMessage) => BotMessageDelivery;
  /** Those of them that wait, and what can be done with them. */
  readonly waiting: WaitingMessages;
  /** One of them is on its way. */
  readonly sending: boolean;
  /**
   * Never rejects. The message stands in `messages` before this returns, and the outcome is the one of the first try:
   * after `not_sent` it waits or says why. With an `operationId` the caller knows its row.
   */
  readonly say: (message: BotMessageInput, operationId?: string) => Promise<MessageOutcome>;
  /** Sends one again that the computer refused, as the same message. */
  readonly sendAgain: (operationId: string) => void;
}

/** What the owner writes in one conversation, from the moment it is sent until its computer shows it. */
export function useOutgoingMessages(
  target: BotActionTarget,
  botId: string,
  {
    id,
    opens,
    online,
    waitsFor = { kind: "computer" },
    content,
    newOperationId,
    onOpened,
  }: {
    readonly id: string | undefined;
    /** The conversation is stored with its first message. */
    readonly opens: boolean;
    readonly online: boolean;
    /** What keeps a message here while the computer is not online. */
    readonly waitsFor?: MessageWait | undefined;
    readonly content: BotConversationContent | undefined;
    readonly newOperationId: () => string;
    readonly onOpened?: ((conversationId: string) => void) | undefined;
  },
): OutgoingConversation {
  const cache = useQueryClient();
  const outgoing = target.outgoing(botId);
  const { messages: all, unsaved } = useStore(outgoing.store, (state) => state);
  const mine = all.filter(({ conversationId }) => conversationId === id);
  const go = () => {
    if (online) void deliverOutgoing(cache, target, botId);
  };
  useOutgoingDelivery(target, botId, { online, waits: all.some(isUnderWay) });
  useOpenedConversation(outgoing, all, onOpened);

  useEffect(
    () => () => {
      if (id !== undefined) outgoing.leave(id);
    },
    [outgoing, id],
  );

  /** What an action answers, and what it leads to. */
  async function after(done: boolean): Promise<WaitingOutcome> {
    if (done) go();
    return done ? "done" : "conflict";
  }
  const every = (ids: readonly string[], act: (one: string) => boolean) =>
    after(ids.map(act).every(Boolean));
  const waiting: WaitingMessages = {
    list: mine.flatMap((message) => listed(message, online, waitsFor)),
    hold: async (operationId) => ((await outgoing.hold(operationId)) ? "done" : "conflict"),
    release(operationId) {
      outgoing.release(operationId);
      go();
    },
    change(operationId, text) {
      const changed = outgoing.want(operationId, now(), text);
      outgoing.release(operationId);
      return after(changed);
    },
    cancel: (ids) => every(ids, outgoing.cancel),
    restore: (operationId) => after(outgoing.restore(operationId)),
    settle() {
      if (id !== undefined) outgoing.settle(id);
    },
    confirm: (ids) => every(ids, (one) => outgoing.want(one, now())),
  };

  return {
    messages: notShown(mine, content?.items ?? []),
    deliveryOf: (message) =>
      outgoingDelivery(message, {
        for: online ? { kind: "computer" } : waitsFor,
        saved: !unsaved.has(message.operationId),
      }),
    waiting,
    sending: mine.some(({ progress }) => progress.state === "sending"),
    async say({ text, attachments = [] }, operationId = newOperationId()) {
      if (id === undefined) throw new Error("Open the Bot conversation first.");
      outgoing.add({
        operationId,
        conversationId: id,
        opensConversation: opens,
        text,
        attachments,
        afterSeq: content?.items.at(-1)?.seq ?? 0,
        wantedAt: now(),
        progress: { state: "waiting" },
      });
      if (online) await deliverOutgoing(cache, target, botId);
      const left = outgoing.store
        .getState()
        .messages.find((each) => each.operationId === operationId);
      if (!left) return "sent";
      if (left.progress.state !== "not_sent" || left.progress.why !== "files_gone")
        return "not_sent";
      // The words and what came with them go back to the field, where they are uploaded again.
      outgoing.remove(operationId);
      return "attachments_gone";
    },
    sendAgain(operationId) {
      if (outgoing.want(operationId, now())) go();
    },
  };
}

function listed(
  { operationId, text, wantedAt, progress }: OutgoingMessage,
  online: boolean,
  waitsFor: MessageWait,
): readonly WaitingMessage[] {
  if (progress.state === "canceled") return [];
  if (progress.state === "not_sent") return [{ id: operationId, text }];
  const at = now();
  const asks = online && progress.state === "waiting" && asksWhetherWanted(wantedAt, at);
  return [
    {
      id: operationId,
      text,
      for: waitsFor,
      ...(asks && { asks: { waited: at > wantedAt ? at - wantedAt : undefined } }),
    },
  ];
}

/** Tells when the first message of a conversation arrived, also one that was written before the page opened. */
function useOpenedConversation(
  outgoing: OutgoingMessages,
  messages: readonly OutgoingMessage[],
  onOpened: ((conversationId: string) => void) | undefined,
) {
  const opened = useEffectEvent((conversationId: string) => onOpened?.(conversationId));
  const opens = messages.some(({ opensConversation }) => opensConversation);
  useEffect(
    () => (opens ? outgoing.onOpened((conversationId) => opened(conversationId)) : undefined),
    [outgoing, opens],
  );
}

/** Those that the computer does not show yet, each below what was written before it. */
function notShown(
  messages: readonly OutgoingMessage[],
  items: readonly BotConversationItem[],
): readonly OutgoingMessage[] {
  const shown = new Map(items.map((item) => [operationOf(item), item.seq]));
  let below = 0;
  return messages.flatMap((message) => {
    const seq = shown.get(message.operationId);
    if (seq !== undefined) below = Math.max(below, seq);
    else return { ...message, afterSeq: Math.max(message.afterSeq, below) };
    return [];
  });
}

/** What a press on the line of a message does, on every client. */
export function messageAct({
  outgoing,
  waiting,
  onRetryCard,
  onChangeModel,
}: {
  readonly outgoing: Pick<OutgoingConversation, "sendAgain">;
  /** `Edit`, `Cancel` and `Undo`, from `useWaitingMessages`. */
  readonly waiting: (id: string, action: "edit" | "cancel" | "undo") => void;
  /** Asks the model once more about a message that it did not answer. */
  readonly onRetryCard: (card: UnansweredCard) => void;
  readonly onChangeModel: () => void;
}) {
  return {
    outgoing({ operationId }: OutgoingMessage, action: MessageAction): void {
      if (action === "try_again") outgoing.sendAgain(operationId);
      else if (action === "use_another_model") onChangeModel();
      else waiting(operationId, action);
    },
    delivered(item: OwnerMessageItem, delivery: BotMessageDelivery, action: MessageAction): void {
      if (action === "use_another_model") onChangeModel();
      else if (action !== "try_again") waiting(messageKey(item), action);
      else if (delivery.state === "failed" && delivery.failure.kind === "no_answer")
        onRetryCard(delivery.failure.card);
    },
  };
}

/** Whether a message has waited so long that the owner is told. One that cannot go now says so at once. */
export function useMessageLate(
  message: Pick<OutgoingMessage, "progress" | "wantedAt"> | undefined,
  online: boolean,
): boolean {
  const progress = message?.progress;
  const since = progress?.state === "sending" ? progress.since : message?.wantedAt;
  const [late, setLate] = useState<number>();
  const waits = progress?.state === "sending" || progress?.state === "waiting";
  useEffect(() => {
    if (since === undefined || !waits) return;
    const left = since + MESSAGE_WAITS_AFTER_MS - now();
    // A clock that jumped back must not hide the line.
    const timer = setTimeout(
      () => setLate(since),
      Math.min(Math.max(0, left), MESSAGE_WAITS_AFTER_MS),
    );
    return () => clearTimeout(timer);
  }, [since, waits]);
  if (!message) return false;
  return !online || progress?.state === "unsure" || (since !== undefined && late === since);
}
