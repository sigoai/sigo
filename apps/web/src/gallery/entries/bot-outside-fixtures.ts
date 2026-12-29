import type { BotConversationTranscript } from "@sigo/bots/contract";

import { GALLERY_NOW } from "../fixtures.ts";
const NOW = GALLERY_NOW.getTime();
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
export const conversations = [
  {
    title: "The payout export times out",
    sourceLabel: "#eng (Telegram)",
    lastActivityAt: NOW - 13 * MIN,
  },
  {
    title: "Which test covers the Safari button?",
    sourceLabel: "Payments (Telegram)",
    lastActivityAt: NOW - 26 * MIN,
  },
  {
    title: "Who looks at the checkout changes this week?",
    sourceLabel: "#eng (Telegram)",
    lastActivityAt: NOW - 2 * HOUR,
  },
  {
    title: "Why did some receipts arrive twice after the change?",
    sourceLabel: "Payments (Telegram)",
    lastActivityAt: NOW - DAY,
  },
  {
    title: "Release notes for 0.2.0",
    sourceLabel: "#eng (Telegram)",
    lastActivityAt: NOW - 7 * DAY,
  },
  {
    title: "Can we still support Safari 15?",
    sourceLabel: "Checkout beta (Telegram)",
    lastActivityAt: NOW - 16 * DAY,
  },
].map((item, i) => ({
  title: item.title,
  sourceLabel: item.sourceLabel,
  lastActivityAt: item.lastActivityAt,
  id: String(i),
  working: i === 0,
  ended: i === 5,
}));

export const outside = {
  id: "0",
  title: "The payout export times out",
  sourceLabel: "#eng (Telegram)",
  lastActivityAt: NOW - 13 * MIN,
  ended: false,
  working: false,
};
const item = { botId: "iris", conversationId: outside.id };
export const transcript: BotConversationTranscript = {
  activeTurn: null,
  compactedThroughSeq: 0,
  items: [
    {
      ...item,
      id: "q",
      seq: 1,
      kind: "user_message",
      turnId: "t1",
      speaker: "Mei",
      source: { kind: "untrusted", label: outside.sourceLabel },
      createdAt: NOW - 26 * MIN,
      text: "Iris, the payout export times out for big merchants. Do you know why?",
    },
    {
      ...item,
      id: "a",
      seq: 2,
      kind: "assistant_message",
      turnId: "t1",
      createdAt: NOW - 25 * MIN,
      parts: [
        {
          kind: "activity",
          id: "activity",
          entries: [
            {
              kind: "tool_activity",
              id: "read",
              summary: "Read 2 Tasks and GitHub",
              toolName: "bot_read_tasks",
              createdAt: NOW - 26 * MIN,
            },
          ],
        },
        {
          kind: "text",
          id: "reply",
          text: "It builds the whole file before it sends anything. A month with more than 50,000 payouts takes over a minute.",
        },
      ],
    },
    {
      ...item,
      id: "q2",
      seq: 3,
      kind: "user_message",
      turnId: "t2",
      speaker: "zio-314",
      source: { kind: "untrusted", label: outside.sourceLabel },
      createdAt: NOW - 14 * MIN,
      text: "Iris, is it the same for the month report?",
    },
    {
      ...item,
      id: "a2",
      seq: 4,
      kind: "assistant_message",
      turnId: "t2",
      createdAt: NOW - 13 * MIN,
      parts: [
        {
          kind: "text",
          id: "reply2",
          text: "No. The month report is made at night, so nobody waits for it.",
        },
      ],
    },
  ],
};
