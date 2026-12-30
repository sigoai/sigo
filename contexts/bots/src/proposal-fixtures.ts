import type { NewBotCard, NewBotDecisionPayload } from "./contract.ts";

export const newBotCard: NewBotCard = {
  id: "card_1",
  botId: "bot_1",
  conversationId: "main_1",
  kind: "new_bot",
  version: 1,
  status: "pending",
  createdAt: 1000,
  updatedAt: 1000,
  payload: {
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
    uses: [
      {
        connectorId: "github",
        service: "GitHub",
        level: "read",
        signIn: false,
        connectionId: "github_1",
      },
    ],
    skills: [{ id: "pr", name: "PR acceptance" }],
    modelId: null,
    computer: "MacBook Pro",
    outsideText: false,
  },
};

const base: NewBotDecisionPayload = { ...newBotCard.payload, skills: [] };
type ProposalState =
  | "open"
  | "onMessage"
  | "now"
  | "full"
  | "signIn"
  | "longText"
  | "outsideText"
  | "models"
  | "noModel"
  | "creating"
  | "failed"
  | "offline";

export const proposalStates: Record<ProposalState, NewBotDecisionPayload> = {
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
        2,
      ),
  },
  outsideText: { ...base, outsideText: true },
  models: base,
  noModel: base,
  creating: base,
  failed: base,
  offline: base,
};

export const createdProposal: NewBotCard = {
  ...newBotCard,
  status: "answered",
  answer: { decision: "created", botId: "bot_2", modelId: "claude-code" },
};
export const proposalLines: Record<string, NewBotCard> = {
  created: createdProposal,
  createdElsewhere: { ...createdProposal, answeredBy: "iPhone" },
  needsSignIn: {
    ...createdProposal,
    answer: { decision: "created", botId: "bot_2", modelId: "claude-code", needsSignIn: "GitHub" },
  },
  declined: { ...newBotCard, status: "answered", answer: { decision: "not_now" } },
  replaced: { ...newBotCard, status: "superseded" },
};
