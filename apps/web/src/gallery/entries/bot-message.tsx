import {
  messageLook,
  type BotMessageDelivery,
  type NotSentReason,
  type UnansweredCard,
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

interface State {
  readonly title: string;
  readonly code: string;
  readonly delivery: BotMessageDelivery;
  readonly late?: boolean;
  readonly online?: boolean;
}

const STATES: readonly State[] = [
  { title: "With the Bot", code: "state=sent", delivery: { state: "delivered" } },
  { title: "Taken into the work it is at", code: "state=seen", delivery: { state: "seen" } },
  {
    title: "Sent while an answer is written",
    code: "state=next",
    delivery: { state: "waiting", for: { kind: "answer", newest: true } },
  },
  {
    title: "The computer has not answered for three seconds",
    code: "state=offline",
    delivery: { state: "waiting", for: { kind: "computer", since: 0 } },
    late: true,
  },
  { title: "The computer said no", code: "state=notSent", delivery: notSent("refused") },
  { title: "It may have arrived", code: "state=notSent", delivery: notSent("no_reply") },
  {
    title: "Not sent, and the computer is away",
    code: "state=notSent",
    delivery: notSent("not_arrived"),
    online: false,
  },
  {
    title: "No answer came",
    code: "state=noAnswer",
    delivery: { state: "failed", failure: { kind: "no_answer", card } },
  },
];

function BotMessageGallery() {
  return STATES.map(({ title, code, delivery, late = false, online = true }) => (
    <GalleryState key={title} title={title} code={code}>
      <div className="box-border w-full max-w-170 bg-surface-pane p-5">
        <BotMessage
          look={messageLook(delivery, {
            botName: "Iris",
            computerName: "MacBook Pro",
            online,
            late,
          })}
          onAction={noop}
        >
          {WORDS}
        </BotMessage>
      </div>
      <div className="box-border w-full max-w-90 bg-surface-pane p-5">
        <BotMessage
          look={messageLook(delivery, {
            botName: "Iris",
            computerName: "MacBook Pro",
            online,
            late,
          })}
          onAction={noop}
        >
          {WORDS}
        </BotMessage>
      </div>
    </GalleryState>
  ));
}

export const botMessageEntries = {
  "bot-message": { covers: [BotMessage], render: BotMessageGallery },
} satisfies GalleryGroup;
