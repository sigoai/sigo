import { useStore } from "@sigo/state/react";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import {
  changeWaitingMessages,
  type BotConversationContent,
  type BotConversationStore,
} from "../client.ts";
import { addBotConversationItems, withMessageWaits } from "../client/conversation-reducer.ts";
import {
  messageKey,
  messagesWithoutRoom,
  type BotDecisionCardView,
  type BotTurnWait,
  type WaitingMessage,
  type WaitingMessageChange,
  type WaitingMessages,
} from "../contract.ts";
import { applyBotWrite, type BotActionTarget } from "./bot-actions.ts";
import { botMutationScope } from "./bot-cache.ts";
import { botQueryKeys } from "./bot-query-options.ts";

/** The computer lets go of a message two minutes after the last word from the device that changes it. */
const HOLD_AGAIN_MS = 45_000;
const CHANGE_WITHIN_MS = 25_000;
const NONE: ReadonlySet<string> = new Set();

/** The message that is changed here. */
interface Holding {
  readonly timer: ReturnType<typeof setInterval>;
  readonly end: () => void;
}

/** The messages of a conversation that its computer has and that no model answers yet. */
export function useHeldMessages(
  target: BotActionTarget,
  botId: string,
  conversation: BotConversationStore,
  {
    id,
    content,
  }: { readonly id: string | undefined; readonly content: BotConversationContent | undefined },
): WaitingMessages {
  const cache = useQueryClient();
  const cards = useStore(conversation.store, ({ live }) => live.decisionCards);
  const turnWait = useStore(
    conversation.store,
    ({ live }) => live.conversationList.find((entry) => entry.id === id)?.waitingTurn,
  );
  const [canceled, setCanceled] = useState<{
    readonly in: string;
    readonly ids: ReadonlySet<string>;
  }>();
  const holding = useRef<Holding>(undefined);
  const ids = canceled && canceled.in === id ? canceled.ids : NONE;
  const items = new Map(content?.items.map((item) => [messageKey(item), item.id]));

  async function change(next: WaitingMessageChange): Promise<boolean> {
    if (id === undefined) return false;
    const { environmentKey, rpc, mutationSignal } = target;
    const current = botMutationScope(cache, environmentKey);
    try {
      const answer = await changeWaitingMessages(
        rpc,
        { botId, conversationId: id },
        next,
        mutationSignal?.(CHANGE_WITHIN_MS),
      );
      if (!current()) return answer.applied;
      applyBotWrite(
        cache,
        environmentKey,
        botId,
        (state) =>
          withMessageWaits(addBotConversationItems(state, id, answer.items), id, answer.waits),
        conversation,
      );
      void cache.invalidateQueries({
        queryKey: botQueryKeys.conversation(environmentKey, botId, id),
      });
      return answer.applied;
    } catch {
      // Without an answer nobody knows, and the next read shows what became of it.
      return false;
    }
  }
  const one = (key: string): readonly [string] => [items.get(key) ?? key];
  const many = (keys: readonly string[]) => keys.map((key) => one(key)[0]);

  /** From here on nobody asks for more time. */
  function letGo(): void {
    clearInterval(holding.current?.timer);
    holding.current = undefined;
  }
  const leave = useEffectEvent(() => {
    const held = holding.current;
    letGo();
    held?.end();
  });
  // Whoever leaves the conversation changes nothing, so what waits for that goes on.
  useEffect(() => leave, [target.environmentKey, botId, id]);

  const mark = (next: (before: ReadonlySet<string>) => ReadonlySet<string>) => {
    if (id === undefined) return;
    setCanceled((now) => ({ in: id, ids: next(now && now.in === id ? now.ids : NONE) }));
  };

  return {
    list: heldMessages(content, cards, turnWait),
    canceled: ids,
    async hold(key) {
      const itemIds = one(key);
      const ask = () => change({ kind: "start_edit", itemIds });
      letGo();
      // Kept before the answer, which can come after the owner has left.
      const held: Holding = {
        timer: setInterval(() => void ask(), HOLD_AGAIN_MS),
        end: () => void change({ kind: "end_edit", itemIds }),
      };
      holding.current = held;
      const inTime = await ask();
      if (!inTime && holding.current === held) letGo();
      return inTime;
    },
    release(key) {
      letGo();
      void change({ kind: "end_edit", itemIds: one(key) });
    },
    change(key, text) {
      letGo();
      return change({ kind: "edit", itemIds: one(key), text });
    },
    async cancel(keys) {
      const inTime = await change({ kind: "cancel", itemIds: many(keys) });
      if (inTime) mark((before) => new Set([...before, ...keys]));
      return inTime;
    },
    async restore(key) {
      const inTime = await change({ kind: "undo_cancel", itemIds: one(key) });
      if (inTime) mark((before) => new Set([...before].filter((each) => each !== key)));
      return inTime;
    },
    settle() {
      if (ids.size > 0) setCanceled(undefined);
    },
    confirm: (keys) => change({ kind: "still_wanted", itemIds: many(keys) }),
  };
}

/**
 * What waits on the computer, in the order of the conversation: for a model, for the owner, for room, or for the other
 * conversations of the Bot.
 */
export function heldMessages(
  content: BotConversationContent | undefined,
  cards: readonly BotDecisionCardView[],
  turnWait?: BotTurnWait,
  now: number = Date.now(),
): readonly WaitingMessage[] {
  if (!content) return [];
  const noRoom = new Set(messagesWithoutRoom(content.items, cards));
  const waits = new Map(
    content.waits?.flatMap((wait) =>
      wait.messages.map(
        ({ id, canEdit, canCancel }) => [id, { wait, canEdit, canCancel }] as const,
      ),
    ),
  );
  return content.items.flatMap((item): WaitingMessage[] => {
    if (item.kind !== "user_message") return [];
    const message = { id: messageKey(item), text: item.text };
    const held = waits.get(item.id);
    if (!held) {
      if (noRoom.has(item.id)) return [{ ...message, for: { kind: "room" } }];
      // Its turn did not start, and it is not in the one that runs. What a chat app brought is changed there.
      if (!item.waits || item.joining || item.source.kind !== "trusted_device") return [];
      if (item.turnId !== turnWait?.turnId)
        return [{ ...message, for: { kind: "answer", newest: true } }];
      const { busyOwnerConversations, busyOutsideConversations } = turnWait;
      return [
        {
          ...message,
          for: { kind: "turn", busyOwnerConversations, busyOutsideConversations },
        },
      ];
    }
    const { wait, canEdit, canCancel } = held;
    return [
      {
        ...message,
        for: wait.reason,
        ...(wait.asks && { asks: { waited: now > wait.since ? now - wait.since : undefined } }),
        ...(!canEdit && { begun: true }),
        ...(!canCancel && { isRead: true }),
      },
    ];
  });
}

/** What waits on the computer and then what this device keeps, which was written later, as one. */
export function joinWaiting(computer: WaitingMessages, device: WaitingMessages): WaitingMessages {
  const there = (id: string) =>
    computer.list.some((message) => message.id === id) || (computer.canceled?.has(id) ?? false);
  const place = (id: string) => (there(id) ? computer : device);
  async function each(
    ids: readonly string[],
    act: (where: WaitingMessages, some: readonly string[]) => Promise<boolean>,
  ) {
    const parts = [
      [computer, ids.filter(there)],
      [device, ids.filter((id) => !there(id))],
    ] as const;
    const done = parts.map(async ([where, some]) => some.length === 0 || act(where, some));
    return (await Promise.all(done)).every(Boolean);
  }
  return {
    list: [...computer.list, ...device.list],
    canceled: computer.canceled,
    hold: (id) => place(id).hold(id),
    release: (id) => place(id).release(id),
    change: (id, text) => place(id).change(id, text),
    cancel: (ids) => each(ids, (where, some) => where.cancel(some)),
    restore: (id) => place(id).restore(id),
    settle() {
      computer.settle();
      device.settle();
    },
    confirm: (ids) => each(ids, (where, some) => where.confirm(some)),
  };
}
