// BotProposalCard and the three proposal states of IOSBotChat (decision 0241).
import type { NewBotCard, NewBotDecisionPayload } from "@sigo/bots/contract";
import { Text, View } from "react-native";

import { BotProposalCard, BotProposalLine } from "../../../bots/bot-proposal-card.tsx";
import { ChatBottomCard } from "../../../ui/patterns/chat-thread/ChatBottomCard.tsx";
import { ChatField } from "../../../ui/patterns/chat-thread/ChatField.tsx";
import { noop } from "../fixtures.ts";
import type { GalleryEntry, GalleryState } from "../gallery-types.ts";
import { codingPlan } from "./feature-bots-fixtures.ts";

const plans = [
  codingPlan("claude-code", "Claude Code", {
    state: "ready",
    codingPlan: "claude-code",
    fix: null,
  }),
  codingPlan("codex", "Codex", { state: "ready", codingPlan: "codex", fix: null }),
];
const base: NewBotDecisionPayload = {
  title: "Create Nova?",
  botId: "bot_2",
  name: "Nova",
  avatar: { seed: 5, tone: 5 },
  summary: "Tells you which pull requests wait for you.",
  responsibility:
    "Look at the pull requests in acme-app that wait for my review. Leave out drafts. Start with the one that has waited longest, and say in one line what each changes. Change nothing on GitHub.",
  start: {
    kind: "routine",
    trigger: { kind: "schedule", scheduleKind: "cron", cron: "0 9 * * 1-5", timezone: "UTC" },
    label: "Weekdays at 9:00",
  },
  uses: [{ connectorId: "github", service: "GitHub", level: "read", signIn: false }],
  skills: [],
  modelId: null,
  computer: "MacBook Pro",
  outsideText: false,
};
const newBotCard: NewBotCard = {
  id: "card_1",
  botId: "bot_1",
  conversationId: "main_1",
  kind: "new_bot",
  version: 1,
  status: "pending",
  createdAt: 1000,
  updatedAt: 1000,
  payload: base,
};
const states = {
  open: base,
  onMessage: {
    ...base,
    start: { kind: "on_message" },
    summary: "Answers questions about the pull requests of acme-app.",
    responsibility:
      "Answer questions about the pull requests of acme-app: what changed, who waits for whom, and which checks failed. Change nothing.",
  },
  now: {
    ...base,
    start: { kind: "now" },
    summary: "Watches the release of acme-app and tells you how it goes.",
    responsibility:
      "Watch the release of acme-app today. Tell me when a check of the release pull request fails, and when all have passed. Change nothing.",
  },
  full: {
    ...base,
    skills: [{ id: "pr", name: "PR acceptance" }],
    uses: [{ connectorId: "github", service: "GitHub", level: "write", signIn: false }],
    responsibility:
      "Look at the pull requests in acme-app that wait for my review. Leave out drafts. Start with the one that has waited longest, and put labels on those that need a second reviewer. Never approve or merge.",
  },
  signIn: {
    ...base,
    uses: [{ connectorId: "github", service: "GitHub", level: "read", signIn: true }],
  },
  longText: {
    ...base,
    responsibility:
      base.responsibility +
      " When a pull request touches the payment code, say so first, and name the files. When its checks failed, say which one and since when. When two pull requests change the same file, put them next to each other.".repeat(
        3,
      ),
  },
  outsideText: { ...base, outsideText: true },
  models: base,
  noModel: base,
  creating: base,
  failed: base,
  offline: base,
} satisfies Record<string, NewBotDecisionPayload>;

function proposal(state: keyof typeof states, bare: boolean) {
  return (
    <BotProposalCard
      bare={bare}
      proposal={states[state]}
      botName="Iris"
      computer="MacBook Pro"
      plans={state === "noModel" ? [] : plans}
      pending={state === "creating"}
      offline={state === "offline"}
      problem={
        state === "failed"
          ? "Nova was not created, and nothing was changed. The disk of MacBook Pro is full."
          : undefined
      }
      onAnswer={noop}
    />
  );
}

const created: NewBotCard = {
  ...newBotCard,
  status: "answered",
  answer: { decision: "created", botId: "bot_2", modelId: "claude-code" },
};
const lines: Record<string, NewBotCard> = {
  created,
  createdElsewhere: { ...created, answeredBy: "iPhone" },
  needsSignIn: {
    ...created,
    answer: { decision: "created", botId: "bot_2", modelId: "claude-code", needsSignIn: "GitHub" },
  },
  declined: { ...newBotCard, status: "answered", answer: { decision: "not_now" } },
  replaced: { ...newBotCard, status: "superseded" },
};

function line(card: NewBotCard) {
  return <BotProposalLine card={card} device="This phone" onOpenBot={noop} />;
}

const cardStates: GalleryState[] = Object.keys(states).map((key) => {
  const state = key as keyof typeof states;
  return { label: `state=${state}, bare=false`, render: () => proposal(state, false) };
});
const bareStates = (["open", "longText", "models", "failed"] as const).map((state) => ({
  label: `state=${state}, bare=true`,
  render: () => <View className="rounded-[26px] bg-surface-card">{proposal(state, true)}</View>,
}));
const lineStates = Object.entries(lines).map(([state, card]) => ({
  label: `state=${state}, bare=false`,
  render: () => line(card),
}));

export const botProposalGalleryEntry: GalleryEntry = {
  component: "BotProposalCard",
  states: [...cardStates, ...bareStates, ...lineStates],
};

function conversation(state: "newBot" | "newBotMade" | "newBotOpened") {
  const opened = state === "newBotOpened";
  const offered = state === "newBot";
  return (
    <View className="bg-surface-grouped">
      <View className="gap-3.5 px-4 py-3">
        {!opened && (
          <Text className="max-w-[82%] self-end rounded-[22px] bg-fill-strong px-4 py-2.5 text-title text-fg">
            Make a Bot that tells me every weekday at 9 which pull requests wait for me.
          </Text>
        )}
        <Text className="text-title text-fg">
          {opened
            ? "I tell you which pull requests wait for you, every weekday at 9:00. The first list comes tomorrow."
            : "Nova can do that. It reads GitHub and changes nothing."}
        </Text>
        {state === "newBotMade" && line(created)}
      </View>
      <ChatBottomCard upper={offered && proposal("open", true)}>
        <ChatField
          value=""
          onChangeText={noop}
          placeholder={offered ? "Or say what to change" : opened ? "Message Nova" : "Message Iris"}
          canSend={false}
          onSend={noop}
        />
      </ChatBottomCard>
    </View>
  );
}

export const botProposalChatGalleryEntry: GalleryEntry = {
  component: "BotProposalChat",
  states: (["newBot", "newBotMade", "newBotOpened"] as const).map((state) => ({
    label: `state=${state}`,
    render: () => conversation(state),
  })),
};
