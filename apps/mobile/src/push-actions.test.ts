import type { PushContent } from "@sigo/notifications/contract";
import { NO_INBOX_MARK, type InboxEntry, type InboxRequest } from "@sigo/terminals/contract";
import { expect, test } from "vitest";

import type { ComputerInbox } from "./inbox/account-inbox-feed.ts";
import {
  BOT_PUSH_ACTION,
  PUSH_ACTION,
  botPushActionIntent,
  botQuestionActions,
  pushActionIntent,
  pushActions,
  stalePresented,
} from "./push-actions.ts";

const request = (address: string, turn = 1): InboxRequest => ({
  reference: { environmentId: "mac", coreId: "core", terminalId: address },
  createdAt: 1,
  turn,
  blockedAt: 10,
});

function content(state: PushContent["state"], asked: InboxRequest | null): PushContent {
  return {
    deliveryId: "00000000-0000-4000-8000-000000000000",
    state,
    title: "agent",
    message: null,
    tail: [],
    thread: "thread",
    request: asked,
    collapse: asked && "collapse",
  };
}

function entry(asked: InboxRequest): InboxEntry {
  return {
    reference: asked.reference,
    group: "attention",
    state: "needs_you",
    title: "agent",
    agent: null,
    kind: "question",
    message: null,
    progress: null,
    since: asked.blockedAt,
    turn: asked.turn,
    parent: null,
    cwd: null,
    request: asked,
    createdAt: asked.createdAt,
    mark: NO_INBOX_MARK,
  };
}

function computer(entries: InboxEntry[], connected = true): ComputerInbox {
  return {
    computer: { id: "mac", name: "Mac", online: true },
    inbox: { entries, fallback: null },
    connected,
    refused: undefined,
  };
}

test("按键和回复要解锁才执行；已读和稍后提醒不用，也不打开 App", () => {
  const actions = pushActions(false);
  expect(actions.map(({ buttonTitle }) => buttonTitle)).toEqual([
    "1",
    "2",
    "⏎",
    "Reply…",
    "Mark as read",
    "Remind in 1 hour",
  ]);
  for (const action of actions.slice(0, 4))
    expect(action.options).toEqual({ isAuthenticationRequired: true, opensAppToForeground: false });
  for (const action of actions.slice(4))
    expect(action.options).toEqual({ opensAppToForeground: false });
  expect(actions[3]!.textInput).toEqual({ submitButtonTitle: "Send", placeholder: "Reply…" });
});

test("Android 12 以下：按键和回复打开 App 确认，已读和稍后提醒仍在后台执行", () => {
  const actions = pushActions(true);
  for (const action of actions.slice(0, 4)) expect(action.options.opensAppToForeground).toBe(true);
  for (const action of actions.slice(4)) expect(action.options.opensAppToForeground).toBe(false);
});

test("动作换算成快速回复的输入或 Inbox 标记", () => {
  expect(pushActionIntent(PUSH_ACTION.key1)).toEqual({
    kind: "reply",
    input: { kind: "key", key: "1" },
  });
  expect(pushActionIntent(PUSH_ACTION.key2)).toEqual({
    kind: "reply",
    input: { kind: "key", key: "2" },
  });
  expect(pushActionIntent(PUSH_ACTION.enter)).toEqual({
    kind: "reply",
    input: { kind: "key", key: "enter" },
  });
  expect(pushActionIntent(PUSH_ACTION.reply, "  先等等\n我在测 ")).toEqual({
    kind: "reply",
    input: { kind: "text", text: "先等等 我在测" },
  });
  expect(pushActionIntent(PUSH_ACTION.reply, " \n ")).toEqual({ kind: "none" });
  expect(pushActionIntent(PUSH_ACTION.read)).toEqual({ kind: "mark", action: "read" });
  expect(pushActionIntent(PUSH_ACTION.snooze)).toEqual({ kind: "mark", action: "snooze" });
  expect(pushActionIntent("expo.modules.notifications.actions.DEFAULT")).toEqual({ kind: "none" });
});

test("打开 App 时清掉已处理和 Inbox 里已经没有的请求，电脑没连上时不动", () => {
  const current = request("t1");
  const answered = request("t2");
  const presented = [
    { environmentId: "mac", content: content("blocked", current) },
    { environmentId: "mac", content: content("blocked", answered) },
    { environmentId: "mac", content: content("handled", answered) },
    { environmentId: "mac", content: content("done", null) },
    { environmentId: "other", content: content("blocked", request("t3")) },
  ];
  expect(stalePresented(presented, [computer([entry(current)])])).toEqual([
    false,
    true,
    true,
    false,
    false,
  ]);
  // Same Terminal enters a new turn: the old Request is no longer active.
  expect(stalePresented(presented.slice(0, 1), [computer([entry(request("t1", 2))])])).toEqual([
    true,
  ]);
  // Do not clear while disconnected (only clear already-handled ones).
  expect(stalePresented(presented, [computer([], false)])).toEqual([
    false,
    false,
    true,
    false,
    false,
  ]);
});

test("Bot lock-screen quick replies apply only to question cards and never to guardrail, delivery, or error", () => {
  const actions = botQuestionActions(false);
  expect(actions.map((action) => action.identifier)).toEqual([
    BOT_PUSH_ACTION.option1,
    BOT_PUSH_ACTION.option2,
    BOT_PUSH_ACTION.reply,
  ]);
  for (const action of actions) {
    expect(action.options).toEqual({ isAuthenticationRequired: true, opensAppToForeground: false });
  }

  const questionContent: PushContent = {
    ...content("blocked", null),
    bot: {
      environmentId: "env-1",
      botId: "bot-iris",
      botName: "Iris",
      cardId: "card-q",
      cardVersion: 2,
      category: "question",
      options: [
        { key: "1", label: "Fix together" },
        { key: "2", label: "Ignore for now" },
      ],
    },
  };
  expect(botPushActionIntent(BOT_PUSH_ACTION.option1, questionContent)).toEqual({
    kind: "bot_answer",
    answer: { kind: "option", optionKey: "1", label: "Fix together" },
  });
  expect(botPushActionIntent(BOT_PUSH_ACTION.option2, questionContent)).toEqual({
    kind: "bot_answer",
    answer: { kind: "option", optionKey: "2", label: "Ignore for now" },
  });
  expect(
    botPushActionIntent(BOT_PUSH_ACTION.reply, questionContent, "  Check Safari\nfirst "),
  ).toEqual({
    kind: "bot_answer",
    answer: { kind: "text", text: "Check Safari first" },
  });

  for (const category of ["guardrail", "delivery", "error"] as const) {
    const blocked: PushContent = {
      ...content("blocked", null),
      bot: {
        environmentId: "env-1",
        botId: "bot-iris",
        botName: "Iris",
        cardId: `card-${category}`,
        cardVersion: 1,
        category,
      },
    };
    expect(botPushActionIntent(BOT_PUSH_ACTION.option1, blocked)).toEqual({ kind: "none" });
    expect(botPushActionIntent(BOT_PUSH_ACTION.reply, blocked, "Approve")).toEqual({
      kind: "none",
    });
  }
});
