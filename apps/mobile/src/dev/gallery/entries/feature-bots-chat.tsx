// Gallery: the bar title and the bottom card of a Bot's chat (IOSBotChat). Nothing here reaches a computer.
import { createBotConversationStore } from "@sigo/bots/client";
import type { BotSummary } from "@sigo/bots/contract";
import { useRef, useState } from "react";
import { View, type TextInputInstance } from "react-native";

import { ActivitySummaryBlock } from "../../../bots/bot-chat-activity.tsx";
import { BotChatComposer, type BotChatComposerProps } from "../../../bots/bot-chat-composer.tsx";
import { BotTimelineGap } from "../../../bots/bot-chat-timeline.tsx";
import { BotOwnerMessage, WaitsForRoom } from "../../../bots/bot-owner-message.tsx";
import { BotReplyBubble } from "../../../bots/bot-reply-bubble.tsx";
import { BotSeen } from "../../../bots/bot-seen.tsx";
import {
  useVoiceDictation,
  type VoiceDictationBackend,
} from "../../../dictation/voice-dictation.ts";
import {
  AgentMark,
  BotAvatar,
  BotDecisionCard,
  LocalTaskRows,
  PageTitle,
} from "../../../ui/index.ts";
import { AfterAnswer } from "../../../ui/patterns/chat-thread/ChatNextStep.tsx";
import { FIXED_NOW, noop } from "../fixtures.ts";
import type { GalleryEntry } from "../gallery-types.ts";
import { GALLERY_BOT_GUARDRAIL } from "./chat-fixtures.tsx";
import { GalleryAttachments, TARGET } from "./feature-bots-attachments.tsx";
import { galleryBot } from "./feature-bots-fixtures.ts";

const IRIS: BotSummary = galleryBot("Iris", 1, { runtime: "cloud" });

const MICROPHONE: VoiceDictationBackend = {
  isAvailable: () => true,
  start: () => Promise.resolve(),
  stop: () => Promise.resolve("Wait for the release"),
  cancel: () => Promise.resolve(),
};

const TOP = {
  bot: IRIS,
  target: undefined,
  proposal: undefined,
  askProblem: undefined,
  busy: false,
  block: undefined,
  live: true,
  offline: false,
  environmentName: "Cloud computer",
  queuedEvents: 0,
  resetTimeLabel: undefined,
  modelReadiness: undefined,
  signingIn: false,
  connectorCards: { render: () => <View />, sheet: <View /> },
  now: FIXED_NOW,
  hasTerminal: () => false,
  onAnswer: noop,
  onOpenTerminal: noop,
  onOpenSettings: noop,
  onOpenModel: noop,
  onStartFresh: noop,
  onOpenOutside: noop,
  onSignIn: noop,
  onResume: noop,
  onViewPlans: undefined,
  onMoveBackToLocal: undefined,
  onMoveToCloud: undefined,
} satisfies BotChatComposerProps["top"];

const ASKS = [
  { key: "ask", since: FIXED_NOW, from: "bot", card: GALLERY_BOT_GUARDRAIL },
] satisfies BotChatComposerProps["asks"];

const STATES: Readonly<
  Record<string, Partial<Pick<BotChatComposerProps, "asks" | "draft" | "onStop" | "after">>>
> = {
  first: {},
  guardrail: { asks: ASKS },
  typing: { draft: "Keep the old page for tests" },
  working: { onStop: noop },
  next: {
    after: (
      <AfterAnswer
        next={{
          name: "Fix the login test",
          question: "Run this command?",
          left: 2,
          mark: <AgentMark agent="claude" size={30} />,
          onOpen: noop,
        }}
        onHome={noop}
      />
    ),
  },
};

const NO_ASKS: BotChatComposerProps["asks"] = [];

function Bottom({
  asks = NO_ASKS,
  draft: first = "",
  onStop,
  after,
}: Partial<Pick<BotChatComposerProps, "asks" | "draft" | "onStop" | "after">>) {
  const [draft, setDraft] = useState(first);
  const input = useRef<TextInputInstance>(null);
  const voice = useVoiceDictation({ backend: MICROPHONE, onTranscript: setDraft });
  return (
    <BotChatComposer
      botName="Iris"
      top={TOP}
      target={TARGET}
      pictures={{
        items: [],
        some: false,
        waiting: false,
        problem: "",
        add: noop,
        remove: noop,
        retry: noop,
        send: async () => undefined,
        sheet: null,
      }}
      asks={asks}
      tasks={{ answer: () => undefined, outcomeOf: () => ({ state: "arrived" }) }}
      inputRef={input}
      draft={draft}
      onDraftChange={setDraft}
      changesTo={undefined}
      onChangesTo={noop}
      onSend={noop}
      onReplyCard={noop}
      sending={false}
      onStop={onStop}
      stopping={false}
      voice={voice}
      connecting={false}
      problem={undefined}
      freshNotice={null}
      onJump={undefined}
      after={after}
    />
  );
}

export const botChatGalleryEntry: GalleryEntry = {
  component: "BotChatComposer",
  states: Object.entries(STATES).map(([state, props]) => ({
    label: `state=${state}`,
    render: () => (
      <View className="gap-[24px] pt-[40px]">
        <View className="px-[20px]">
          <PageTitle
            mark={<BotAvatar seed={IRIS.avatar.seed} tone={IRIS.avatar.tone} size="bar" />}
            title="Iris"
            subtitle="Cloud computer"
          />
        </View>
        <Bottom {...props} />
      </View>
    ),
  })),
};

const SEEN = createBotConversationStore("iris");
SEEN.apply({
  kind: "part_started",
  revision: 1,
  botId: "iris",
  conversationId: "iris",
  turnId: "now",
  startedAt: FIXED_NOW,
  part: { kind: "status", id: "status", status: "thinking" },
});

function Mine({
  id,
  text,
  waits = false,
}: {
  readonly id: string;
  readonly text: string;
  readonly waits?: boolean;
}) {
  return (
    <BotOwnerMessage
      withBot={!waits}
      botName="Iris"
      item={{
        id,
        kind: "user_message",
        botId: "iris",
        conversationId: "iris",
        turnId: id,
        seq: 1,
        createdAt: FIXED_NOW,
        text,
        source: { kind: "trusted_device" },
      }}
    />
  );
}

/** The two sides of a Bot's conversation (decision 0249), and one that has no room (0272). */
export const botConversationGalleryEntry: GalleryEntry = {
  component: "BotReplyBubble",
  states: [
    {
      label: "state=full",
      render: () => (
        <GalleryAttachments>
          <View className="gap-[24px] px-[20px] pt-4">
            <View className="gap-[6px]">
              <Mine id="ask" text="Write the release notes for 0.2.0 from what was merged." waits />
              <WaitsForRoom />
            </View>
            <BotDecisionCard
              botName="Iris"
              currentDeviceLabel="iPhone"
              when="now"
              onAnswer={noop}
              onStartFresh={noop}
              card={{
                id: "full",
                botId: "iris",
                conversationId: "iris",
                kind: "error",
                status: "pending",
                version: 1,
                payload: {
                  title: "This conversation is full",
                  summary:
                    "Iris could not sum up the older messages, so there is no room for a new one. Nothing was deleted.",
                  cause: "context_full",
                  retryItemId: "ask",
                },
                createdAt: FIXED_NOW,
                updatedAt: FIXED_NOW,
              }}
            />
          </View>
        </GalleryAttachments>
      ),
    },
    {
      label: "state=seen",
      render: () => (
        <GalleryAttachments>
          <View className="px-[20px]">
            <Mine id="first" text={"People can\u2019t pay in Safari. Can you look?"} />
            <BotTimelineGap />
            <BotReplyBubble
              text={"- Safari holds the click back\n- The payment window opens too late"}
            />
            <BotTimelineGap />
            <View className="gap-[6px]">
              <Mine id="now" text="Now make the checkout page open faster." />
              <BotSeen conversation={SEEN} turnId="now" />
            </View>
          </View>
        </GalleryAttachments>
      ),
    },
    {
      label: "state=working",
      render: () => (
        <GalleryAttachments>
          <View className="px-[20px]">
            <Mine id="now" text="Now make the checkout page open faster." />
            <BotTimelineGap />
            <BotReplyBubble
              text={
                "On it. It starts with `loadCart`:\n\n```ts\nawait Promise.all([loadCart(id), loadPrices(region), loadCoupons(id)]);\n```\n\n- Load the cart first\n- Then the prices"
              }
            />
            <BotTimelineGap />
            <LocalTaskRows
              onOpen={noop}
              tasks={[
                {
                  id: "faster",
                  title: "Make the checkout page open faster",
                  line: "Claude Code is finding what is slow",
                  sign: "working",
                  agent: "claude-code",
                },
                {
                  id: "coupons",
                  title: "Let two coupons work together",
                  line: "Codex is writing the tests",
                  sign: "working",
                  agent: "codex",
                },
              ]}
            />
            <BotTimelineGap />
            <ActivitySummaryBlock id="now" label="Planning the next step" entries={[]} live />
          </View>
        </GalleryAttachments>
      ),
    },
  ],
};
