// Gallery: what the owner wrote to a Bot, and what became of it (BotMessage board, decision 0272).
import {
  messageLook,
  type BotMessageDelivery,
  type NotSentReason,
  type UnansweredCard,
} from "@sigo/bots/contract";
import { View } from "react-native";

import {
  BotReplyBubble,
  BotStoppedNote,
  BotWithdrawnReply,
} from "../../../bots/bot-reply-bubble.tsx";
import { BotMessage } from "../../../ui/index.ts";
import { noop } from "../fixtures.ts";
import type { GalleryEntry } from "../gallery-types.ts";

const card: UnansweredCard = {
  id: "card",
  botId: "iris",
  conversationId: "iris",
  kind: "error",
  status: "pending",
  version: 1,
  createdAt: 0,
  updatedAt: 0,
  payload: {
    title: "DeepSeek stopped before answering",
    summary: "DeepSeek did not reply.",
    cause: "model",
    retryItemId: "ask",
  },
};
const notSent = (why: NotSentReason): BotMessageDelivery => ({
  state: "failed",
  failure: { kind: "not_sent", why },
});

const STATES: readonly (readonly [label: string, delivery: BotMessageDelivery])[] = [
  ["state=sent", { state: "delivered" }],
  ["state=offline", { state: "waiting", for: { kind: "computer", since: 0 } }],
  ["state=notSent", notSent("refused")],
  ["state=notSent, it may have arrived", notSent("no_reply")],
  ["state=noAnswer", { state: "failed", failure: { kind: "no_answer", card } }],
];

export const botMessageGalleryEntry: GalleryEntry = {
  component: "BotMessage",
  states: STATES.map(([label, delivery]) => ({
    label,
    render: () => (
      <View className="px-[20px]">
        <BotMessage
          look={messageLook(delivery, {
            botName: "Iris",
            computerName: "MacBook Pro",
            online: true,
            late: true,
          })}
          onAction={noop}
        >
          Write the release notes for 0.2.0 from what was merged.
        </BotMessage>
      </View>
    ),
  })),
};

const NOTES = "Sigo 0.2.0 lets a Bot look after several conversations at once.";
const NEWEST = " And a terminal opens the way you left it";

/** An answer that is not a plain finished text (BotReply board, decision 0272). */
export const botReplyGalleryEntry: GalleryEntry = {
  component: "BotReplyBubble",
  states: [
    {
      label: "state=writing",
      render: () => <BotReplyBubble text={NOTES + NEWEST} streaming fresh={NEWEST.length} />,
    },
    {
      label: "state=stopped",
      render: () => (
        <View className="gap-[8px]">
          <BotReplyBubble text={NOTES} />
          <BotStoppedNote />
        </View>
      ),
    },
    {
      label: "state=withdrawn",
      render: () => (
        <BotWithdrawnReply
          text="The release notes are done. I also posted them in #eng, so that the team can read along."
          botName="Iris"
          onTryAgain={noop}
        />
      ),
    },
  ],
};
