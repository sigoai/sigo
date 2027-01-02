// Gallery: the bar title and the bottom card of a Bot's chat (IOSBotChat). Nothing here reaches a computer.
import { stillWantedWords, type BotSummary } from "@sigo/bots/contract";
import type { WaitingMessagesView } from "@sigo/bots/headless";
import { useRef, useState } from "react";
import { View, type TextInputInstance } from "react-native";

import { BotNowLine } from "../../../bots/bot-chat-activity.tsx";
import { BotChatComposer, type BotChatComposerProps } from "../../../bots/bot-chat-composer.tsx";
import { BotTimelineGap } from "../../../bots/bot-chat-timeline.tsx";
import { BotOwnerMessage } from "../../../bots/bot-owner-message.tsx";
import { BotReplyBubble } from "../../../bots/bot-reply-bubble.tsx";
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
  result: undefined,
  proposal: undefined,
  askProblem: undefined,
  busy: false,
  block: undefined,
  live: true,
  offline: false,
  environmentName: "Cloud computer",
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
  onOpenChanges: noop,
  onOpenPreview: noop,
  onRequestChanges: noop,
  onShowNewer: undefined,
  onSignIn: noop,
  onResume: noop,
  onViewPlans: undefined,
  onMoveBackToLocal: undefined,
} satisfies BotChatComposerProps["top"];

const ASKS = [
  { key: "ask", since: FIXED_NOW, from: "bot", card: GALLERY_BOT_GUARDRAIL },
] satisfies BotChatComposerProps["asks"];

interface BottomState extends Partial<Pick<BotChatComposerProps, "asks" | "onStop" | "after">> {
  readonly draft?: string;
  /** What stands in the field or above it about messages that wait. */
  readonly field?: Partial<WaitingMessagesView>;
  readonly offline?: true;
}

const STATES: Readonly<Record<string, BottomState>> = {
  first: {},
  guardrail: { asks: ASKS },
  typing: { draft: "Keep the old page for tests" },
  working: { onStop: noop },
  asleepBefore: { offline: true },
  waitEdit: {
    field: { editing: true, draft: "Write the release notes for 0.2.0, without the fixes." },
  },
  stillWanted: {
    field: {
      question: {
        ...stillWantedWords(1, 7 * 3_600_000, "Mac mini, which is back now"),
        onCancel: noop,
        onAnswer: noop,
      },
    },
  },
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

function Bottom({ asks = NO_ASKS, draft: first = "", onStop, after, field, offline }: BottomState) {
  const [draft, setDraft] = useState(first);
  const input = useRef<TextInputInstance>(null);
  const voice = useVoiceDictation({ backend: MICROPHONE, onTranscript: setDraft });
  return (
    <BotChatComposer
      botName="Iris"
      top={offline ? { ...TOP, block: "offline", live: false, environmentName: "Mac mini" } : TOP}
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
      waiting={{
        draft,
        onDraftChange: setDraft,
        editing: false,
        stopEditing: noop,
        find: () => undefined,
        isCanceled: () => false,
        shows: () => "line",
        act: noop,
        question: undefined,
        take: () => false,
        ...field,
      }}
      waits={false}
      waitsFor={{ kind: "computer" }}
      onSend={noop}
      onReplyCard={noop}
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
      delivery={
        waits
          ? {
              state: "waiting",
              for: { kind: "room" },
              kept: "computer",
              changeable: false,
            }
          : { state: "delivered" }
      }
      onAction={noop}
      botId="iris"
      computerName="MacBook Pro"
      online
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

/** The two sides of a Bot's conversation (decision 0249). */
export const botConversationGalleryEntry: GalleryEntry = {
  component: "BotReplyBubble",
  states: [
    {
      label: "state=full",
      render: () => (
        <GalleryAttachments>
          <View className="gap-[24px] px-[20px] pt-4">
            <Mine id="ask" text="Write the release notes for 0.2.0 from what was merged." waits />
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
      label: "state=sent",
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
            <BotNowLine words="Checking the result" since={undefined} avatar={IRIS.avatar} />
          </View>
        </GalleryAttachments>
      ),
    },
  ],
};

/** What a Bot does now (BotReply board). The seconds since it began, at the moment the state is shown. */
const STEPS = { thinking: ["Thinking", 1], step: ["Reading what was merged", 8] } as const;

export const botNowGalleryEntry: GalleryEntry = {
  component: "BotNowLine",
  states: [...Object.entries(STEPS), ["stepLong", ["Waiting for Linear", 80]] as const].map(
    ([state, [words, seconds]]) => ({
      label: `state=${state}`,
      render: () => (
        <View className="py-4">
          <BotNowLine words={words} since={Date.now() - seconds * 1000} avatar={IRIS.avatar} />
        </View>
      ),
    }),
  ),
};
