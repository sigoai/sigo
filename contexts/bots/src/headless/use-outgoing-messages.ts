import { DOMAIN_CODES, isDaemonRpcError } from "@sigo/daemon-protocol";
import { useStore } from "@sigo/state/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import {
  getBotConversation,
  sendBotMessage,
  type BotConversationContent,
  type BotConversationStore,
  type MessageOutcome,
} from "../client.ts";
import { notSentReason } from "../client/bots-errors.ts";
import {
  MESSAGE_WAITS_AFTER_MS,
  type BotConversationItem,
  type BotConversationTranscript,
  type BotMessageDelivery,
  type BotMessageInput,
  type MessageAction,
  type OutgoingMessage,
  type SendBotMessageResponse,
  type UnansweredCard,
} from "../contract.ts";
import {
  addBotItem,
  addBotMessage,
  applyBotWrite,
  botMutationPolicy,
  requireLiveBot,
  type BotActionTarget,
} from "./bot-actions.ts";
import { botMutationScope, patchBotCatalog } from "./bot-cache.ts";
import { botQueryKeys } from "./bot-query-options.ts";

const ANSWER_WITHIN_MS = 25_000;
/** A window that was closed while it sent a message says nothing of it after this. */
const TRY_IS_OVER_MS = ANSWER_WITHIN_MS + 5_000;
const LOOK_AGAIN_MS = 5_000;

const now = () => Date.now();
const isOver = (since: number) => now() - since > TRY_IS_OVER_MS;

export interface OutgoingConversation {
  /** What this device wrote here and the computer has not shown yet, in the order it was written. */
  readonly messages: readonly OutgoingMessage[];
  /** One of them is on its way. */
  readonly sending: boolean;
  /** Never rejects. The message stands in `messages` before this returns. */
  readonly say: (message: BotMessageInput) => Promise<MessageOutcome>;
  /** Sends one again that did not go, as the same message. */
  readonly sendAgain: (operationId: string) => void;
  /** Takes one out that did not go, to change it or to drop it. */
  readonly takeBack: (operationId: string) => void;
}

/** What the owner writes in one conversation, from the moment it is sent until its computer shows it. */
export function useOutgoingMessages(
  target: BotActionTarget,
  botId: string,
  conversation: BotConversationStore,
  {
    id,
    opens,
    online,
    content,
    newOperationId,
    onOpened,
  }: {
    readonly id: string | undefined;
    /** The conversation is stored with its first message. */
    readonly opens: boolean;
    readonly online: boolean;
    readonly content: BotConversationContent | undefined;
    readonly newOperationId: () => string;
    readonly onOpened?: ((conversationId: string) => void) | undefined;
  },
): OutgoingConversation {
  const cache = useQueryClient();
  const { environmentKey, rpc, mutationSignal } = target;
  const outgoing = target.outgoing(botId);
  const current = botMutationScope(cache, environmentKey);
  const all = useStore(outgoing.store, (messages) => messages);
  const mine = all.filter(({ conversationId }) => conversationId === id);
  const key = botQueryKeys.conversation(environmentKey, botId, id ?? "");

  /** The computer has it: its item takes the place of what this device kept. */
  function arrived(
    message: OutgoingMessage,
    item: BotConversationItem,
    response?: SendBotMessageResponse,
  ) {
    const { conversationId } = item;
    applyBotWrite(
      cache,
      environmentKey,
      botId,
      (state) => (response ? addBotMessage(state, response) : addBotItem(state, item)),
      conversation,
    );
    // The conversation that this message opened shows it at once, and is read behind it.
    cache.setQueryData<BotConversationTranscript>(
      botQueryKeys.conversation(environmentKey, botId, conversationId),
      (read) => {
        if (!read)
          return message.opensConversation
            ? { items: [item], activeTurn: null, compactedThroughSeq: 0 }
            : undefined;
        return read.items.some((each) => each.id === item.id)
          ? read
          : { ...read, items: [...read.items, item] };
      },
    );
    outgoing.arrived(message.operationId, item.seq);
    if (message.opensConversation) onOpened?.(conversationId);
  }

  const send = useMutation({
    ...botMutationPolicy,
    mutationKey: key,
    // One after the other, so that they arrive in the order in which they were written.
    scope: { id: JSON.stringify(key) },
    mutationFn(message: OutgoingMessage) {
      requireLiveBot(target, conversation);
      const { conversationId, text, operationId, opensConversation, attachments } = message;
      return sendBotMessage(
        rpc,
        {
          botId,
          conversationId,
          text,
          operationId,
          opensConversation,
          ...(attachments.length > 0 && { attachmentIds: attachments.map((each) => each.id) }),
        },
        mutationSignal?.(ANSWER_WITHIN_MS),
      );
    },
    onSuccess(response, message) {
      if (!current()) return;
      arrived(message, response.userItem, response);
      patchBotCatalog(cache, environmentKey, response.bot);
    },
    onSettled: (_response, _error, { conversationId, opensConversation }) => {
      if (!opensConversation)
        void cache.invalidateQueries({
          queryKey: botQueryKeys.conversation(environmentKey, botId, conversationId),
        });
    },
  });

  async function deliver(message: OutgoingMessage): Promise<MessageOutcome> {
    outgoing.sending(message.operationId);
    try {
      await send.mutateAsync(message);
      return "sent";
    } catch (error) {
      const why = notSentReason(error);
      outgoing.failed(message.operationId, why);
      return why === "files_gone" ? "attachments_gone" : "not_sent";
    }
  }

  // Without an answer nobody knows whether the message arrived. The conversation itself tells.
  const unsure = mine.filter(
    ({ operationId, progress }) =>
      (progress.state === "sending" && !outgoing.isSending(operationId)) ||
      (progress.state === "not_sent" && progress.why === "no_reply"),
  );
  useQuery({
    queryKey: [...key, "arrived"],
    enabled: online && id !== undefined && unsure.length > 0,
    retry: false,
    staleTime: 0,
    gcTime: 0,
    refetchInterval: LOOK_AGAIN_MS,
    async queryFn({ signal }) {
      const items = await itemsThere(target, botId, id ?? "", signal);
      if (!current()) return null;
      for (const { operationId } of unsure) {
        // Another try may have begun meanwhile, or the owner took it back.
        const message = outgoing.store.getState().find((each) => each.operationId === operationId);
        if (!message || outgoing.isSending(operationId)) continue;
        const { progress } = message;
        const item = items.find((each) => operationOf(each) === operationId);
        if (item) arrived(message, item);
        else if (progress.state === "not_sent" || isOver(progress.since))
          outgoing.failed(operationId, "not_arrived");
      }
      return null;
    },
  });

  return {
    messages: notShown(mine, content?.items ?? []),
    sending: mine.some(({ operationId }) => outgoing.isSending(operationId)),
    async say({ text, attachments = [] }) {
      if (id === undefined) throw new Error("Open the Bot conversation first.");
      const message: OutgoingMessage = {
        operationId: newOperationId(),
        conversationId: id,
        opensConversation: opens,
        text,
        attachments,
        afterSeq: content?.items.at(-1)?.seq ?? 0,
        progress: { state: "sending", since: now() },
      };
      outgoing.add(message);
      const outcome = await deliver(message);
      // The words and what came with them go back to the field, where they are uploaded again.
      if (outcome === "attachments_gone") outgoing.remove(message.operationId);
      return outcome;
    },
    sendAgain(operationId) {
      const message = mine.find((each) => each.operationId === operationId);
      if (message?.progress.state === "not_sent") void deliver(message);
    },
    takeBack: outgoing.remove,
  };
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
  onEdit,
  onRetryCard,
  onChangeModel,
}: {
  readonly outgoing: Pick<OutgoingConversation, "sendAgain" | "takeBack">;
  /** Puts the words in the message field. */
  readonly onEdit: (text: string) => void;
  /** Asks the model once more about a message that it did not answer. */
  readonly onRetryCard: (card: UnansweredCard) => void;
  readonly onChangeModel: () => void;
}) {
  return {
    outgoing({ operationId, text }: OutgoingMessage, action: MessageAction): void {
      if (action === "try_again") return outgoing.sendAgain(operationId);
      outgoing.takeBack(operationId);
      if (action === "edit") onEdit(text);
    },
    delivered(delivery: BotMessageDelivery, action: MessageAction): void {
      if (action === "use_another_model") onChangeModel();
      else if (delivery.state === "failed" && delivery.failure.kind === "no_answer")
        onRetryCard(delivery.failure.card);
    },
  };
}

const operationOf = (item: BotConversationItem) =>
  item.kind === "user_message" ? item.operationId : undefined;

/** A conversation that is not there has no messages. */
async function itemsThere(
  { rpc }: BotActionTarget,
  botId: string,
  id: string,
  signal: AbortSignal,
): Promise<readonly BotConversationItem[]> {
  try {
    return (await getBotConversation(rpc, botId, id, signal)).items;
  } catch (error) {
    if (isDaemonRpcError(error) && error.domainCode === DOMAIN_CODES.BOT_CONVERSATION_NOT_FOUND)
      return [];
    throw error;
  }
}

/** Whether a message has waited for its computer so long that the owner is told. */
export function useMessageLate(message: Pick<OutgoingMessage, "progress"> | undefined): boolean {
  const progress = message?.progress;
  const since = progress?.state === "sending" ? progress.since : undefined;
  const [late, setLate] = useState<number>();
  useEffect(() => {
    if (since === undefined) return;
    const left = since + MESSAGE_WAITS_AFTER_MS - Date.now();
    const timer = setTimeout(() => setLate(since), Math.max(0, left));
    return () => clearTimeout(timer);
  }, [since]);
  return since !== undefined && late === since;
}
