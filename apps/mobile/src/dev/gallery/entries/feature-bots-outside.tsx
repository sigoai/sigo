import type { BotConversationTranscript, OutsideConversation } from "@sigo/bots/contract";
import { View } from "react-native";

import { BotOutsideConversation } from "../../../bots/bot-outside-conversation.tsx";
import { BotOutsideList } from "../../../bots/bot-outside-list.tsx";
import { BotOwnerMessage } from "../../../bots/bot-owner-message.tsx";
import { FIXED_NOW, noop } from "../fixtures.ts";
import type { GalleryEntry } from "../gallery-types.ts";
import { EXPORT_FILE, EXPORT_PICTURE, GalleryAttachments } from "./feature-bots-attachments.tsx";

const minute = 60_000;
const bot = { id: "iris", name: "Iris", avatar: { seed: 1, tone: 1 } } as const;
const conversations: readonly OutsideConversation[] = [
  {
    title: "The payout export times out",
    sourceLabel: "#eng (Telegram)",
    lastActivityAt: FIXED_NOW - 13 * minute,
  },
  {
    title: "Which test covers the Safari button?",
    sourceLabel: "Payments (Telegram)",
    lastActivityAt: FIXED_NOW - 26 * minute,
  },
  {
    title: "Who looks at the checkout changes this week?",
    sourceLabel: "#eng (Telegram)",
    lastActivityAt: FIXED_NOW - 120 * minute,
  },
  {
    title: "Can we still support Safari 15?",
    sourceLabel: "Checkout beta (Telegram)",
    lastActivityAt: FIXED_NOW - 18000 * minute,
  },
].map((row, index) => ({
  title: row.title,
  sourceLabel: row.sourceLabel,
  lastActivityAt: row.lastActivityAt,
  id: String(index),
  ended: index === 3,
  working: index === 0,
}));
const outside = {
  id: "0",
  title: "The payout export times out",
  sourceLabel: "#eng (Telegram)",
  lastActivityAt: FIXED_NOW - 13 * minute,
  ended: false,
  working: false,
};
const item = { botId: "iris", conversationId: outside.id };
const transcript: BotConversationTranscript = {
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
      createdAt: FIXED_NOW - 26 * minute,
      text: "Iris, the payout export times out for big merchants. Do you know why?",
    },
    {
      ...item,
      id: "a",
      seq: 2,
      kind: "assistant_message",
      turnId: "t1",
      createdAt: FIXED_NOW - 25 * minute,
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
              createdAt: FIXED_NOW - 26 * minute,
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
      createdAt: FIXED_NOW - 14 * minute,
      text: "Iris, is it the same for the month report?",
    },
    {
      ...item,
      id: "a2",
      seq: 4,
      kind: "assistant_message",
      turnId: "t2",
      createdAt: FIXED_NOW - 13 * minute,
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

/** An image and a file came with two of the messages. */
const withAttachments: BotConversationTranscript = {
  ...transcript,
  items: transcript.items.map((row) => {
    if (row.id === "q") return { ...row, attachments: [EXPORT_PICTURE] };
    if (row.id === "q2")
      return {
        ...row,
        text: "Iris, is November in here complete?",
        attachments: [EXPORT_FILE],
      };
    return row.id === "a2" && row.kind === "assistant_message"
      ? { ...row, parts: [{ kind: "text", id: "all", text: "Yes, all 1,204 payouts are there." }] }
      : row;
  }),
};

export const outsideGalleryEntries: readonly GalleryEntry[] = [
  {
    component: "BotOwnerMessage",
    states: [
      {
        label: "state=viaTelegram",
        render: () => (
          <BotOwnerMessage
            delivery={{ state: "delivered" }}
            onAction={noop}
            botId="iris"
            computerName="MacBook Pro"
            online
            botName="Iris"
            item={{
              id: "owner",
              kind: "user_message",
              botId: "iris",
              conversationId: "iris",
              turnId: "owner",
              seq: 1,
              createdAt: FIXED_NOW,
              text: "Now make the checkout page open faster.",
              source: { kind: "chat_account", label: "Telegram" },
            }}
          />
        ),
      },
    ],
  },
  {
    component: "BotOutsideList",
    states: ["outside", "outsideOffline", "outsideEmpty"].map((state) => ({
      label: `state=${state}`,
      render: () => (
        <BotOutsideList
          botName="Iris"
          now={FIXED_NOW}
          conversations={state === "outsideEmpty" ? [] : conversations}
          offline={state === "outsideOffline"}
          onOpen={noop}
        />
      ),
    })),
  },
  {
    component: "BotOutsideConversation",
    states: ["idle", "working", "offline", "ended", "pictures"].map((state) => ({
      label: `state=${state}`,
      render: () => (
        <GalleryAttachments>
          <View className="h-[640px]">
            <BotOutsideConversation
              animateActivity={false}
              bot={bot}
              outside={{ ...outside, ended: state === "ended" }}
              transcript={
                state === "working"
                  ? {
                      ...transcript,
                      items: transcript.items.slice(0, 3),
                      activeTurn: {
                        conversationId: outside.id,
                        turnId: "t2",
                        startedAt: FIXED_NOW - 12000,
                        parts: [
                          {
                            kind: "status",
                            id: "status",
                            status: "tool",
                            toolName: "Reading how the month report is made",
                          },
                        ],
                      },
                    }
                  : state === "pictures"
                    ? withAttachments
                    : transcript
              }
              now={FIXED_NOW}
              offline={state === "offline"}
              onStop={noop}
              stopping={false}
              notStopped={false}
              onFresh={noop}
            />
          </View>
        </GalleryAttachments>
      ),
    })),
  },
];
