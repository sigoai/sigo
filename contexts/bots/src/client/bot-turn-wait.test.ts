import { BotsService } from "@sigo/daemon-protocol";
import { serveTestRpc } from "@sigo/daemon-protocol/testing";
import { expect, test } from "vitest";

import { createBotConversationStore, listBotConversations } from "../client.ts";
import type { BotConversationSummary } from "../contract.ts";

const botId = "bot_123456abcdef";

function summary(id: string, more: Partial<BotConversationSummary> = {}): BotConversationSummary {
  return {
    id,
    scope: "side",
    title: `Topic ${id}`,
    titleSource: "first_words",
    lastMessagePreview: "Done.",
    lastMessageSeq: 4,
    readSeq: 4,
    unread: false,
    lastActivityAt: 5,
    archivedAt: null,
    ...more,
  };
}

const main = summary(botId, { scope: "main", title: "", titleSource: null });
const waitingTurn = { turnId: "turn_4", busyOwnerConversations: 2, busyOutsideConversations: 1 };

test("the list names the turn of a conversation that waits for a slot", async () => {
  // The wire names no title source for Main and leaves out the time of an archive that never was.
  const proto = (listed: BotConversationSummary) => ({
    id: listed.id,
    scope: listed.scope,
    title: listed.title,
    titleSource: listed.titleSource ?? "",
    lastMessagePreview: listed.lastMessagePreview,
    lastMessageSeq: listed.lastMessageSeq,
    readSeq: listed.readSeq,
    unread: listed.unread,
    lastActivityAt: listed.lastActivityAt,
  });
  const rpc = await serveTestRpc((server) => {
    server.handleUnary(BotsService.method.listBotConversations, async () => ({
      conversations: [
        proto(main),
        proto(summary("side_busy")),
        { ...proto(summary("side_waits")), waitingTurn },
        { ...proto(summary("side_full")), summaryFailed: true },
      ],
    }));
  });
  expect(await listBotConversations(rpc, botId)).toEqual([
    main,
    summary("side_busy"),
    summary("side_waits", { waitingTurn }),
    summary("side_full", { summaryFailed: true }),
  ]);
});

test("the stream says when a turn waits and when it has started", () => {
  const conversation = createBotConversationStore(botId, undefined);
  const waits = () =>
    conversation.store
      .getState()
      .live.conversationList.map(({ id, waitingTurn: wait }) => [id, wait?.turnId]);
  let revision = 1;
  const updated = (changed: BotConversationSummary) =>
    conversation.apply({
      kind: "conversation_updated",
      revision: (revision += 1),
      botId,
      conversation: changed,
    });
  updated(main);
  updated(summary("side_waits", { waitingTurn }));
  expect(waits()).toEqual([
    [botId, undefined],
    ["side_waits", "turn_4"],
  ]);
  updated(summary("side_waits"));
  expect(waits()).toEqual([
    [botId, undefined],
    ["side_waits", undefined],
  ]);
});
