import { expect, test } from "vitest";

import type { ActiveBotTurn, BotConversationItem } from "./conversation-schemas.ts";
import type { BotDecisionCardView } from "./decision-card-schemas.ts";
import {
  asksWhetherWanted,
  isToldByMessage,
  messageDelivery,
  messageLook,
  outgoingDelivery,
  stillWantedWords,
  turnProgress,
  type MessageWait,
  type NotSentReason,
  type OutgoingMessage,
} from "./message-delivery.ts";
import { aroundAnswer, withOutgoing, withTimed } from "./message-rows.ts";

const at = { botId: "iris", conversationId: "main", createdAt: 1, turnId: "t1" } as const;
const asked = (seq: number, turnId = "t1") =>
  ({
    ...at,
    kind: "user_message",
    id: `ask-${seq}`,
    seq,
    turnId,
    text: "Hello",
    source: { kind: "trusted_device" },
  }) as const;
const reply = (seq: number, turnId = "t1"): BotConversationItem => ({
  ...at,
  kind: "assistant_message",
  id: `reply-${seq}`,
  seq,
  turnId,
  parts: [],
});
const failure = (more: object = {}, payload: object = {}) =>
  ({
    id: "card",
    botId: "iris",
    conversationId: "main",
    kind: "error",
    status: "pending",
    version: 1,
    createdAt: 2,
    payload: {
      title: "Codex stopped before answering",
      summary: "Codex exited with code 1 before its first reply.",
      cause: "model",
      retryItemId: "ask-1",
      ...payload,
    },
    ...more,
  }) as unknown as BotDecisionCardView;
const message = (progress: OutgoingMessage["progress"], afterSeq = 1): OutgoingMessage => ({
  operationId: "op",
  conversationId: "main",
  opensConversation: false,
  text: "Hello",
  attachments: [],
  afterSeq,
  wantedAt: 1,
  progress,
});
const PLACE = {
  botName: "Iris",
  computerName: "the Cloud computer",
  online: true,
  late: false,
  device: "this iPhone",
};
const HERE = { for: { kind: "computer" }, saved: true } as const;
const delivery = (progress: OutgoingMessage["progress"], more: Partial<typeof HERE> = {}) =>
  outgoingDelivery(message(progress), { ...HERE, ...more });
const notSent = (why: NotSentReason, online = true) =>
  messageLook(delivery({ state: "not_sent", why }), { ...PLACE, online });

test("nothing is said of a message while all goes well", () => {
  expect(messageLook(delivery({ state: "sending", since: 1 }), PLACE)).toEqual({ filled: true });
  expect(messageLook({ state: "delivered" }, PLACE)).toEqual({ filled: true });
  expect(messageLook({ state: "answered" }, PLACE)).toEqual({ filled: true });
});

const waits = { ...PLACE, late: true, computerName: "Mac mini" };

test("a message that waits says for what, where it is kept and when it goes", () => {
  expect(messageLook(delivery({ state: "waiting" }), waits)).toEqual({
    filled: false,
    change: ["edit", "cancel"],
    line: {
      text: "Waits for Mac mini. Kept on this iPhone and sent while Sigo is open.",
      actions: ["edit", "cancel"],
    },
  });
  const words = (wait: MessageWait, device: string) =>
    messageLook(outgoingDelivery(message({ state: "waiting" }), { for: wait, saved: true }), {
      ...waits,
      device,
    }).line?.text;
  expect(words({ kind: "connection" }, "this browser")).toBe(
    "Waits for a connection. Kept in this browser and sent while Sigo is open.",
  );
  expect(words({ kind: "cloud_time" }, "this Mac")).toBe(
    "Waits for the Cloud computer. Kept on this Mac and sent while Sigo is open.",
  );
});

test("a device without room does not promise to keep a message", () => {
  const unsaved = outgoingDelivery(message({ state: "waiting" }), { ...HERE, saved: false });
  expect(messageLook(unsaved, waits).line?.text).toBe(
    "Waits for Mac mini. There is no room to keep it on this iPhone, so leave Sigo open.",
  );
});

test("a message that may have arrived can neither be changed nor taken back", () => {
  for (const progress of [{ state: "unsure" }, { state: "sending", since: 1 }] as const)
    expect(messageLook(delivery(progress), waits)).toMatchObject({
      change: [],
      line: {
        text: "Waits for Mac mini. Kept on this iPhone and sent while Sigo is open.",
        actions: [],
      },
    });
});

test("of several that wait only the newest has the line", () => {
  const waiting = delivery({ state: "waiting" });
  expect(messageLook(waiting, { ...waits, shows: "beside" })).toEqual({
    filled: false,
    change: ["edit", "cancel"],
  });
  expect(messageLook(waiting, { ...waits, shows: "editing" })).toEqual({
    filled: false,
    editing: true,
  });
  expect(messageLook(delivery({ state: "canceled" }), waits)).toEqual({
    filled: false,
    canceled: true,
    line: { text: "Canceled", actions: ["undo"] },
  });
});

test("only an old message asks whether it is still wanted, also when the clock jumped back", () => {
  const hour = 3_600_000;
  const written = 1_800_000_000_000;
  expect(asksWhetherWanted(written, written + 5.9 * hour)).toBe(false);
  expect(asksWhetherWanted(written, written + 6 * hour)).toBe(true);
  // A clock that is set right by a few seconds says nothing.
  expect(asksWhetherWanted(written, written - 20_000)).toBe(false);
  expect(asksWhetherWanted(written, written - hour)).toBe(true);
  expect(stillWantedWords(1, 7.5 * hour, "Mac mini")).toEqual({
    title: "Do you still need this answered?",
    text: "Your message waited 7 hours for Mac mini, which is back now.",
    cancel: "Cancel message",
    answer: "Answer it",
  });
  expect(stillWantedWords(3, 72 * hour, "Mac mini")).toMatchObject({
    title: "Do you still need these 3 answered?",
    text: "Your messages waited up to 3 days for Mac mini, which is back now.",
  });
  expect(stillWantedWords(1, undefined, "Mac mini").text).toBe(
    "Your message waited for Mac mini, which is back now.",
  );
});

test("a refusal says why, and offers another try only where one can help", () => {
  expect(notSent("bot_paused").line).toEqual({
    problem: "Not sent.",
    text: "Iris is paused.",
    actions: ["try_again", "edit", "cancel"],
  });
  expect(notSent("files_gone").line?.actions).toEqual(["edit", "cancel"]);
  expect(notSent("conversation_gone").line?.actions).toEqual(["edit", "cancel"]);
});

test("a message is delivered until the reply to it is there", () => {
  const first = asked(1);
  expect(messageDelivery(first, [first], []).state).toBe("delivered");
  expect(messageDelivery(first, [first, reply(2, "other")], []).state).toBe("delivered");
  expect(messageDelivery(first, [first, reply(2)], []).state).toBe("answered");
});

test("a turn without an answer is told under its message, until it is tried again", () => {
  const first = asked(1);
  const unanswered = messageDelivery(first, [first], [failure()]);
  expect(messageLook(unanswered, PLACE)).toEqual({
    filled: true,
    line: {
      problem: "No answer.",
      text: "Codex exited with code 1 before its first reply.",
      actions: ["try_again", "use_another_model"],
    },
  });
  // While a later message is answered, the model is not asked about this one as well.
  expect(messageLook(unanswered, { ...PLACE, answering: true }).line?.actions).toEqual([
    "use_another_model",
  ]);
  expect(messageDelivery(asked(3), [first], [failure()]).state).toBe("delivered");
  const again = failure({ status: "answered", answer: { decision: "retry" } });
  expect(messageDelivery(first, [first], [again]).state).toBe("delivered");

  expect(isToldByMessage(failure())).toBe(true);
  expect(isToldByMessage(again)).toBe(true);
  // A restart can have cut off work that was half done, and a Task has no message.
  expect(isToldByMessage(failure({}, { cause: "interrupted" }))).toBe(false);
  expect(isToldByMessage(failure({}, { retryItemId: undefined }))).toBe(false);
});

test("a message that did not go stays where it was written", () => {
  const rows = [asked(1), { kind: "report" as const }, asked(3)];
  const placed = withOutgoing(rows, [
    message({ state: "not_sent", why: "refused" }, 1),
    { ...message({ state: "sending", since: 1 }, 3), operationId: "last" },
  ]);
  expect(placed.map((row) => ("id" in row ? row.id : row.kind))).toEqual([
    "ask-1",
    "report",
    "op",
    "ask-3",
    "last",
  ]);
});

test("a message that has no room is not with the Bot, and only the newest says what it waits for", () => {
  const items = [asked(1), asked(2, "t2")];
  const full = (seq: number) =>
    failure({ id: `full-${seq}` }, { cause: "context_full", retryItemId: `ask-${seq}` });
  const look = (seq: 1 | 2, changeable = false) =>
    messageLook(messageDelivery(asked(seq), items, [full(2), full(1)], changeable), PLACE);
  expect(look(1)).toEqual({ filled: false, change: [] });
  expect(look(2)).toEqual({
    filled: false,
    change: [],
    line: { text: "Waits until there is room", actions: [] },
  });
  // It can be changed as soon as the computer takes changes of what it keeps.
  expect(look(1, true)).toEqual({ filled: false, change: ["edit", "cancel"] });
  expect(look(2, true).line?.actions).toEqual(["edit", "cancel"]);
  // The card at the bottom has what can be done about it.
  expect(isToldByMessage(full(1))).toBe(false);
});

const waiting = (seq: number) => ({ ...asked(seq, "t2"), waits: true });
const turn = (...parts: ActiveBotTurn["parts"]): ActiveBotTurn => ({
  conversationId: "main",
  turnId: "t1",
  startedAt: 1,
  parts,
});
const text = { kind: "text", id: "reply", text: "Once upon" } as const;
const tool = { kind: "status", id: "status", status: "tool" } as const;

test("a message sent while an answer is written is next, and the newest of several says so", () => {
  const items = [asked(1), waiting(2), waiting(3)];
  const look = (seq: number, active: ActiveBotTurn | null) =>
    messageLook(messageDelivery(waiting(seq), items, [], false, turnProgress(active)), PLACE);
  expect(look(2, turn(text))).toEqual({ filled: false, change: [] });
  expect(look(3, turn(text))).toEqual({
    filled: false,
    change: [],
    line: { text: "Iris answers this next", actions: [] },
  });
  // While a tool runs, it can still go into the work, also when the answer has begun above it.
  expect(look(3, turn(tool, text))).toEqual({ filled: true });
  expect(aroundAnswer(items, turnProgress(turn(tool, text))).below).toHaveLength(2);
  expect(look(3, turn(tool))).toEqual({ filled: true });
  expect(look(3, null)).toEqual({ filled: true });
});

test("a message that the model took in says Seen, under the newest one", () => {
  const items = [asked(1), asked(2), asked(3)];
  const active = turn(tool, { kind: "seen", id: "seen", messageIds: ["ask-2", "ask-3"] });
  expect(messageDelivery(asked(2), items, [], false, turnProgress(active)).state).toBe("delivered");
  expect(
    messageLook(messageDelivery(asked(3), items, [], false, turnProgress(active)), PLACE),
  ).toEqual({
    filled: true,
    line: { text: "Seen", actions: [] },
  });
});

test("what is answered next stands below the answer that is being written", () => {
  const rows = withOutgoing([asked(1), waiting(2)], [message({ state: "sending", since: 1 }, 2)]);
  const ids = (list: readonly { readonly id: string }[]) => list.map(({ id }) => id);
  const split = aroundAnswer(rows, turnProgress(turn(text)));
  expect([ids(split.above), ids(split.below)]).toEqual([["ask-1"], ["ask-2", "op"]]);
  expect(aroundAnswer(rows, turnProgress(turn(tool))).below).toEqual([]);
  // Before its turn starts, the answer above it can be there already.
  const answered = aroundAnswer([asked(1), waiting(2), reply(3)], turnProgress(null));
  expect(ids(answered.above)).toEqual(["ask-1", "reply-3", "ask-2"]);
});

test("a message that waited stays below the answer, and a report stands at its time", () => {
  const said = [
    { id: "ask", createdAt: 1 },
    { id: "answer", createdAt: 5 },
    { id: "waited", createdAt: 3 },
    { id: "late", createdAt: 9 },
  ];
  const placed = withTimed(said, [
    { id: "last", createdAt: 10 },
    { id: "report", createdAt: 7 },
  ]);
  expect(placed.map(({ id }) => id)).toEqual(["ask", "answer", "waited", "report", "late", "last"]);
});
