import { DaemonRpcError, DOMAIN_CODES, StatusCode } from "@sigo/daemon-protocol";
import { createTestQueryClient } from "@sigo/state/testing";
import { expect, test } from "vitest";

import type { BotSummary, OutgoingMessage } from "../contract.ts";
import { createBotComputer } from "../testing/bot-computer.ts";
import { deliverOutgoing } from "./outgoing-delivery.ts";

const bot: BotSummary = {
  id: "bot_iris",
  ownerConversationId: "bot_iris",
  ownerConversationScope: "main",
  environmentId: "env",
  name: "Iris",
  preset: "issue-to-pr",
  avatar: { seed: 1, tone: 1 },
  responsibility: "",
  runtime: "local",
  agentDriver: "claude-code",
  status: "active",
  createdAt: 1000,
  updatedAt: 2000,
  lastActivityAt: 2000,
  lastMessagePreview: "",
  lastMessageSeq: 0,
  readSeq: 0,
  unread: false,
  needsYouCount: 0,
  inProgressCount: 0,
  pausedAt: null,
  soulUpdatedAt: 1000,
  soulUpdatedBy: "user",
  memoryUpdatedAt: 1000,
  memoryUpdatedBy: "bot",
  memoryNoteCount: 0,
  autonomyLevel: "answer_for_me",
  guardrails: [],
};
const HOUR = 3_600_000;

function setup() {
  const computer = createBotComputer(bot);
  const cache = createTestQueryClient();
  const outgoing = computer.target.outgoing(bot.id);
  const keep = (operationId: string, more: Partial<OutgoingMessage> = {}) =>
    outgoing.add({
      operationId,
      conversationId: bot.id,
      opensConversation: false,
      text: operationId,
      attachments: [],
      afterSeq: 0,
      wantedAt: Date.now(),
      progress: { state: "waiting" },
      ...more,
    });
  return {
    computer,
    outgoing,
    keep,
    deliver: () => deliverOutgoing(cache, computer.target, bot.id),
    sent: () => computer.asked("SendBotMessage").map((input) => input["operationId"]),
    left: () =>
      outgoing.store
        .getState()
        .messages.map(({ operationId, progress }) => `${operationId} ${progress.state}`),
  };
}

test("what waited goes in the order it was written, under its own number", async () => {
  const { keep, deliver, sent, left } = setup();
  for (const id of ["one", "two", "three"]) keep(id);
  await Promise.all([deliver(), deliver()]);
  expect(sent()).toEqual(["one", "two", "three"]);
  expect(left()).toEqual([]);
});

test("a message whose answer was lost is looked for before it goes again, and nothing overtakes it", async () => {
  const { computer, keep, deliver, sent, left } = setup();
  keep("one");
  keep("two");
  computer.losing.add("SendBotMessage");
  await deliver();
  expect(left()).toEqual(["one unsure", "two waiting"]);
  computer.losing.clear();
  await deliver();
  expect(sent()).toEqual(["one", "two"]);
  expect(left()).toEqual([]);
});

test("a try that never reached the computer goes again as the same message", async () => {
  const { computer, keep, deliver, sent, left } = setup();
  keep("one", { progress: { state: "sending", since: 1 } });
  computer.failing.set("GetBotConversation", new Error("Away"));
  await deliver();
  // Nobody knows yet, so it is not sent either.
  expect(left()).toEqual(["one unsure"]);
  expect(sent()).toEqual([]);
  computer.failing.clear();
  await deliver();
  expect(sent()).toEqual(["one"]);
});

test("an old message waits for its owner, and so does what was written after it", async () => {
  const { outgoing, keep, deliver, sent } = setup();
  keep("old", { wantedAt: Date.now() - 7 * HOUR });
  keep("new");
  await deliver();
  expect(sent()).toEqual([]);
  outgoing.want("old", Date.now());
  await deliver();
  expect(sent()).toEqual(["old", "new"]);
});

test("an old message that arrived at the time asks nothing", async () => {
  const { computer, keep, deliver, sent, left } = setup();
  computer.wrote(bot.id, "old", "turn-0", "old");
  keep("old", { wantedAt: Date.now() - 7 * HOUR, progress: { state: "unsure" } });
  await deliver();
  expect(sent()).toEqual([]);
  expect(left()).toEqual([]);
});

test("a message that is refused says why, and those after it go on", async () => {
  const { computer, keep, deliver, left } = setup();
  keep("one");
  const gone = new DaemonRpcError(StatusCode.NOT_FOUND, DOMAIN_CODES.BOT_NOT_FOUND, "gone");
  computer.failing.set("SendBotMessage", gone);
  await deliver();
  expect(left()).toEqual(["one not_sent"]);
  computer.failing.clear();
  keep("two");
  await deliver();
  expect(left()).toEqual(["one not_sent"]);
});

test("nothing goes while a message is changed, and then the new words go in its place", async () => {
  const { outgoing, computer, keep, deliver, sent } = setup();
  keep("one");
  keep("two");
  await outgoing.hold("one");
  await deliver();
  expect(sent()).toEqual([]);
  outgoing.want("one", Date.now(), "New words");
  outgoing.release("one");
  await deliver();
  expect(computer.asked("SendBotMessage").map(({ text }) => text)).toEqual(["New words", "two"]);
});
