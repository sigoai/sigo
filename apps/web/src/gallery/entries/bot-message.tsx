import {
  messageLook,
  type BotMessageDelivery,
  type MessageWait,
  type NotSentReason,
  type UnansweredCard,
  type WaitingPlace,
} from "@sigo/bots/contract";

import { BotMessage } from "../../ui/index.ts";
import type { GalleryGroup } from "../entry.ts";
import { GalleryState } from "../gallery-frame.tsx";

const noop = () => undefined;
const WORDS = "Write the release notes for 0.2.0 from what was merged.";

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

interface State {
  readonly title: string;
  readonly code: string;
  readonly delivery: BotMessageDelivery;
  readonly shows?: WaitingPlace;
  readonly online?: boolean;
}

const COMPUTER = { kind: "computer" } as const;
const BUSY = { kind: "turn", busyOwnerConversations: 3, busyOutsideConversations: 0 } as const;
const STATES: readonly State[] = [
  { title: "With the Bot", code: "state=sent", delivery: { state: "delivered" } },
  { title: "Taken into the work it is at", code: "state=seen", delivery: { state: "seen" } },
  {
    title: "Sent while an answer is written",
    code: "state=next",
    delivery: waits({ kind: "answer", newest: true }, { kept: "computer", changeable: false }),
  },
  { title: "The computer is offline", code: "state=offline", delivery: waits(COMPUTER) },
  {
    title: "This device is offline",
    code: "state=noConnection",
    delivery: waits({ kind: "connection" }),
  },
  {
    title: "The Cloud computer is used up for today",
    code: "state=time",
    delivery: waits({ kind: "cloud_time" }),
  },
  {
    title: "The Bot answers in as many other conversations as it can",
    code: "state=turns",
    delivery: waits(BUSY, { kept: "computer" }),
  },
  {
    title: "This device has no room for it",
    code: "state=offline",
    delivery: waits(COMPUTER, { kept: "nowhere" }),
  },
  {
    title: "It may have arrived",
    code: "state=offline",
    delivery: waits(COMPUTER, { changeable: false }),
  },
  {
    title: "One of several, under the pointer or with the focus",
    code: "state=earlierPointed",
    delivery: waits(COMPUTER),
    shows: "beside",
  },
  {
    title: "Its words are in the field",
    code: "state=editing",
    delivery: waits(COMPUTER),
    shows: "editing",
  },
  { title: "Canceled", code: "state=canceled", delivery: { state: "canceled" } },
  { title: "The computer said no", code: "state=notSent", delivery: notSent("refused") },
  {
    title: "Not sent, and the computer is away",
    code: "state=notSent",
    delivery: notSent("refused"),
    online: false,
  },
  {
    title: "No answer came",
    code: "state=noAnswer",
    delivery: { state: "failed", failure: { kind: "no_answer", card } },
  },
];

function BotMessageGallery() {
  return STATES.map(({ title, code, delivery, shows, online = true }) => (
    <GalleryState key={title} title={title} code={code}>
      {["max-w-170", "max-w-90"].map((width) => (
        <div key={width} className={`box-border w-full ${width} bg-surface-pane p-5`}>
          <BotMessage
            look={messageLook(delivery, {
              botName: "Iris",
              computerName: "MacBook Pro",
              online,
              late: true,
              shows,
              device: "this browser",
            })}
            onAction={noop}
          >
            {WORDS}
          </BotMessage>
        </div>
      ))}
    </GalleryState>
  ));
}

export const botMessageEntries = {
  "bot-message": { covers: [BotMessage], render: BotMessageGallery },
} satisfies GalleryGroup;
