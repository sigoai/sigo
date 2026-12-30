import type { BotConversationItem } from "@sigo/bots/contract";
import { expect, test } from "vitest";

import { waitingMessageId } from "./bot-turn-waits.tsx";

const message = (id: string, turnId: string): BotConversationItem => ({
  kind: "user_message",
  id,
  botId: "bot_1",
  conversationId: "side_1",
  seq: Number(id.at(-1)),
  turnId,
  text: "Write that down.",
  source: { kind: "trusted_device" },
  createdAt: 1,
});

const wait = { turnId: "turn_2", busyOwnerConversations: 3, busyOutsideConversations: 0 };

test("the line stands under the newest message of the turn that waits, until that turn runs", () => {
  const items = [
    message("item_1", "turn_1"),
    message("item_2", "turn_2"),
    message("item_3", "turn_2"),
  ];
  expect(waitingMessageId(items, null, wait)).toBe("item_3");
  expect(waitingMessageId(items, null, undefined)).toBeUndefined();
  // Nothing of that turn is shown here, so there is no message to stand under.
  expect(waitingMessageId(items.slice(0, 1), null, wait)).toBeUndefined();
  // The stream says that the turn runs before the list drops the wait.
  const running = { conversationId: "side_1", turnId: "turn_2", startedAt: 2, parts: [] };
  expect(waitingMessageId(items, running, wait)).toBeUndefined();
});
