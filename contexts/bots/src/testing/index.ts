export {
  createConnectorAwareBotResponder,
  createDefaultBotResponder,
  createRoutineAwareBotResponder,
  createScriptedBotResponder,
  type DefaultBotResponderRequest,
  type DefaultBotResponderStep,
} from "./scripted-bot-responder.ts";

import type { NewBotCard } from "../contract.ts";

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
