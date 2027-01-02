// Gallery: what the owner wrote to a Bot, and what became of it (BotMessage board, decision 0277).
import {
  messageLook,
  type BotMessageDelivery,
  type MessageWait,
  type NotSentReason,
  type UnansweredCard,
  type WaitingPlace,
} from "@sigo/bots/contract";
import { View } from "react-native";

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

const waits = (wait: MessageWait, over: object = {}): BotMessageDelivery => ({
  state: "waiting",
  for: wait,
  kept: "device",
  changeable: true,
  ...over,
});
const COMPUTER = { kind: "computer" } as const;
const BUSY = { kind: "turn", busyOwnerConversations: 3, busyOutsideConversations: 0 } as const;

const STATES: readonly (readonly [
  label: string,
  delivery: BotMessageDelivery,
  shows?: WaitingPlace,
])[] = [
  ["state=sent", { state: "delivered" }],
  ["state=seen", { state: "seen" }],
  ["state=next", waits({ kind: "answer", newest: true }, { kept: "computer", changeable: false })],
  ["state=offline", waits(COMPUTER)],
  ["state=noConnection", waits({ kind: "connection" })],
  ["state=time", waits({ kind: "cloud_time" })],
  ["state=turns", waits(BUSY, { kept: "computer" })],
  ["state=offline, no room on this phone", waits(COMPUTER, { kept: "nowhere" })],
  ["state=offline, it may have arrived", waits(COMPUTER, { changeable: false })],
  ["state=earlier", waits(COMPUTER), "beside"],
  ["state=editing", waits(COMPUTER), "editing"],
  ["state=canceled", { state: "canceled" }],
  ["state=notSent", notSent("refused")],
  ["state=noAnswer", { state: "failed", failure: { kind: "no_answer", card } }],
];

export const botMessageGalleryEntry: GalleryEntry = {
  component: "BotMessage",
  states: STATES.map(([label, delivery, shows]) => ({
    label,
    render: () => (
      <View className="px-[20px]">
        <BotMessage
          look={messageLook(delivery, {
            botName: "Iris",
            computerName: "MacBook Pro",
            online: true,
            late: true,
            shows,
            device: "this iPhone",
          })}
          onAction={noop}
        >
          Write the release notes for 0.2.0 from what was merged.
        </BotMessage>
      </View>
    ),
  })),
};
