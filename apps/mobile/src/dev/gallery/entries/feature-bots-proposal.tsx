// BotProposalCard and the three proposal states of IOSBotChat (decision 0241).
import type { NewBotCard } from "@sigo/bots/contract";
import { createdProposal, proposalLines, proposalStates } from "@sigo/bots/proposal-fixtures";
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
function proposal(state: keyof typeof proposalStates, bare: boolean) {
  return (
    <BotProposalCard
      bare={bare}
      proposal={proposalStates[state]}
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

function line(card: NewBotCard) {
  return <BotProposalLine card={card} device="This phone" onOpenBot={noop} />;
}

const cardStates: GalleryState[] = Object.keys(proposalStates).map((key) => {
  const state = key as keyof typeof proposalStates;
  return { label: `state=${state}, bare=false`, render: () => proposal(state, false) };
});
const bareStates = (["open", "longText", "models", "failed"] as const).map((state) => ({
  label: `state=${state}, bare=true`,
  render: () => <View className="rounded-[26px] bg-surface-card">{proposal(state, true)}</View>,
}));
const lineStates = Object.entries(proposalLines).map(([state, card]) => ({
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
        {state === "newBotMade" && line(createdProposal)}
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
