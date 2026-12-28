import { expect, test } from "vitest";

import { botRowState } from "./bot-row-state.ts";

const bot = { status: "active", runtime: "local" } as const;
const presence = {
  computerName: "Studio",
  offline: false,
  queuedCount: 0,
  quotaExhausted: false,
};
const asks = [
  { since: 20, text: "Later" },
  { since: 10, text: "Add an index?" },
];
const work = { title: "Checking error 8F21", since: 30 };

test.each([
  ["what waits longest comes first", { bot, presence, asks, work }, "Add an index?", "attention"],
  ["then what it works on", { bot, presence, asks: [], work }, "Checking error 8F21", "active"],
  ["then that it is free", { bot, presence, asks: [] }, "Nothing to do", undefined],
  [
    "offline names the computer",
    { bot, presence: { ...presence, offline: true, queuedCount: 2 }, asks: [], work },
    "Studio is offline, 2 queued",
    undefined,
  ],
  [
    "paused names who did it",
    { bot: { ...bot, status: "paused" as const }, presence, asks: [] },
    "Paused by you",
    undefined,
  ],
  [
    "a cloud Bot without time says so",
    {
      bot: { status: "active", runtime: "cloud" } as const,
      presence: { ...presence, offline: true, quotaExhausted: true },
      asks: [],
    },
    "Paused, cloud time used up today",
    undefined,
  ],
])("%s", (_name, input, line, status) => {
  const state = botRowState(input);
  expect([state.line, state.status]).toEqual([line, status]);
});

test("a paused Bot that still asks shows the question, and stays quiet", () => {
  expect(botRowState({ bot: { ...bot, status: "paused" }, presence, asks })).toEqual({
    line: "Add an index?",
    status: "attention",
    since: 10,
    quiet: true,
  });
});
