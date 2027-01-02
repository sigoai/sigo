// What the owner said stands in the conversation from the moment it leaves, before the computer has it (decision 0279).
import type { BotConversationItem } from "@sigo/bots/contract";
import { useState } from "react";

interface GoingMessage {
  /** Its row keeps this ID when the computer has the message, so nothing is drawn again. */
  readonly id: string;
  readonly text: string;
  /** The last item before it. */
  readonly after: number;
  readonly createdAt: number;
  /** The computer has it. */
  readonly arrived: boolean;
}

export interface GoingMessages {
  /** The conversation with the message that is on its way. */
  readonly items: readonly BotConversationItem[];
  /** Gives the ID of its row. */
  readonly go: (text: string) => string;
  readonly arrive: (id: string) => void;
  /** It did not arrive: its words are in the field again. */
  readonly drop: (id: string) => void;
}

/** One message at a time: the field waits for the last one. */
export function useGoingMessage(
  botId: string,
  items: readonly BotConversationItem[],
): GoingMessages {
  const [going, setGoing] = useState<GoingMessage>();
  return {
    items: withGoingMessage(botId, items, going),
    go(text) {
      const last = items.at(-1);
      const id = `going:${Date.now()}`;
      setGoing({
        id,
        text,
        after: last?.seq ?? -1,
        // The clock of the computer may be ahead, and the newest is last.
        createdAt: Math.max(Date.now(), (last?.createdAt ?? 0) + 1),
        arrived: false,
      });
      return id;
    },
    arrive: (id) => setGoing((now) => (now?.id === id ? { ...now, arrived: true } : now)),
    drop: (id) => setGoing((now) => (now?.id === id ? undefined : now)),
  };
}

export function withGoingMessage(
  botId: string,
  items: readonly BotConversationItem[],
  going: GoingMessage | undefined,
): readonly BotConversationItem[] {
  if (!going) return items;
  const { id, text, after, createdAt, arrived } = going;
  const real = items.find(
    (item) => item.kind === "user_message" && item.seq > after && item.text === text,
  );
  if (real) return items.map((item) => (item === real ? { ...real, id } : item));
  if (arrived) return items;
  return [
    ...items,
    {
      kind: "user_message",
      id,
      botId,
      conversationId: items.at(-1)?.conversationId ?? botId,
      seq: after + 1,
      turnId: id,
      text,
      source: { kind: "trusted_device" },
      createdAt,
    },
  ];
}
