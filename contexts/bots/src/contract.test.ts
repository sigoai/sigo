import { expect, test } from "vitest";

import {
  BOT_CONVERSATION_STARTERS,
  buildNewBotCreateRequest,
  buildOpeningAssistantMessage,
  createDefaultBotGuardrails,
  DEFAULT_GUARDRAILS_SUMMARY,
  DEFAULT_NEW_BOT_AVATAR,
  DEFAULT_NEW_BOT_NAME,
  formatBotCreatedNotice,
  formatDecisionResolvedLine,
  formatDeliveryElapsed,
  formatDeliveryMaterialsSummary,
  isBotFirstMessageState,
  MAX_BOT_DOCUMENT_CHARS,
  projectBotTasksToInbox,
  type BotConversationItem,
  type BotDecisionCardView,
  type BotTask,
} from "./contract.ts";
import { createDefaultBotResponder } from "./testing/index.ts";

test("first-message contract: canonical starters, guardrails summary, created notice, and state detection", () => {
  expect(BOT_CONVERSATION_STARTERS).toEqual([
    "Take issues assigned to me and open PRs with evidence",
    "Watch Sentry and fix new errors on a branch",
    "Review PRs against their checklist",
  ]);
  expect(DEFAULT_GUARDRAILS_SUMMARY).toBe(
    "Three guardrails are on by default: merging to main needs your approval, stop at login or 2FA, and a single task session lasts at most 2 hours.",
  );
  expect(formatBotCreatedNotice("local", "MacBook Pro")).toBe(
    "Just created · running on MacBook Pro",
  );
  expect(formatBotCreatedNotice("local", "   ")).toBe("Just created · running on this computer");
  expect(formatBotCreatedNotice("cloud", "MacBook Pro")).toBe(
    "Just created · running on the cloud computer",
  );
  expect(buildOpeningAssistantMessage("Nova")).toBe(
    "I am Nova. What should I take on? Pick a starter, or just tell me in your own words.",
  );
  expect(MAX_BOT_DOCUMENT_CHARS).toBe(256_000);
  expect(DEFAULT_NEW_BOT_NAME).toBe("Nova");
  expect(DEFAULT_NEW_BOT_AVATAR).toEqual({ seed: 5, tone: 5 });
  const builtDefault = buildNewBotCreateRequest({
    name: "  Nova  ",
    avatar: DEFAULT_NEW_BOT_AVATAR,
    runtime: "local",
  });
  expect(builtDefault).toEqual({
    name: "Nova",
    preset: "blank",
    avatar: { seed: 5, tone: 5 },
    responsibility: "",
    runtime: "local",
    agentDriver: "claude-code",
  });
  expect("imports" in builtDefault).toBe(false);
  expect(
    buildNewBotCreateRequest({
      name: "Shipper",
      avatar: { seed: 2, tone: 3 },
      runtime: "cloud",
      agentDriver: "codex",
    }),
  ).toEqual({
    name: "Shipper",
    preset: "blank",
    avatar: { seed: 2, tone: 3 },
    responsibility: "",
    runtime: "cloud",
    agentDriver: "codex",
  });

  const baseItems: BotConversationItem[] = [
    {
      kind: "system_notice",
      id: "n1",
      botId: "bot_1",
      seq: 1,
      code: "created",
      text: "Just created · running on MacBook Pro",
      createdAt: 1000,
    },
    {
      kind: "assistant_message",
      id: "a1",
      botId: "bot_1",
      seq: 2,
      turnId: "t1",
      parts: [
        {
          id: "reply",
          kind: "text",
          text: "I am Nova. What should I take on? Pick a starter, or just tell me in your own words.",
        },
      ],
      createdAt: 1000,
    },
  ];
  expect(isBotFirstMessageState({ items: baseItems })).toBe(true);
  expect(
    isBotFirstMessageState({
      items: [
        ...baseItems,
        {
          kind: "decision_card",
          id: "d1",
          botId: "bot_1",
          seq: 3,
          cardId: "card_connect",
          createdAt: 1001,
        },
      ],
    }),
  ).toBe(true);
  expect(isBotFirstMessageState({ items: baseItems, hasEarlierMessages: true })).toBe(false);
  expect(
    isBotFirstMessageState({
      items: baseItems,
      activeTurn: {
        turnId: "t2",
        parts: [],
        startedAt: 2000,
      },
    }),
  ).toBe(false);
  const firstStarter = BOT_CONVERSATION_STARTERS[0];
  expect(firstStarter).toBe("Take issues assigned to me and open PRs with evidence");
  expect(
    isBotFirstMessageState({
      items: [
        ...baseItems,
        {
          kind: "user_message",
          id: "u1",
          botId: "bot_1",
          seq: 3,
          turnId: "t2",
          text: firstStarter ?? "",
          steered: false,
          createdAt: 2000,
        },
      ],
    }),
  ).toBe(false);
  expect(isBotFirstMessageState({ items: baseItems.slice(1) })).toBe(false);
});

test("projects Needs you, In progress (including Waiting), and unread Done only", () => {
  const bot = {
    id: "bot_1",
    environmentId: "env_1",
    name: "Iris",
    avatar: { seed: 1, tone: 1 as const },
  };
  const baseTask = (overrides: Partial<BotTask>): BotTask => ({
    id: "task_1",
    botId: "bot_1",
    number: 1,
    title: "Fix Safari click",
    source: "conversation",
    acceptanceCriteria: [],
    status: "in_progress",
    attemptCount: 2,
    retryCount: 0,
    maxRetries: 2,
    read: false,
    createdAt: 1000,
    updatedAt: 2000,
    ...overrides,
  });

  const tasks: BotTask[] = [
    baseTask({ id: "t_planned", number: 1, title: "Planned work", status: "planned" }),
    baseTask({ id: "t_canceled", number: 2, title: "Canceled work", status: "canceled" }),
    baseTask({ id: "t_done_read", number: 3, title: "Done read", status: "done", read: true }),
    baseTask({
      id: "t_done_unread",
      number: 4,
      title: "Done unread",
      status: "done",
      read: false,
      updatedAt: 3000,
    }),
    baseTask({
      id: "t_waiting",
      number: 5,
      title: "Waiting CI",
      status: "waiting",
      waitingReason: "ci",
      updatedAt: 4000,
    }),
    baseTask({
      id: "t_progress",
      number: 6,
      title: "Active work",
      status: "in_progress",
      updatedAt: 5000,
    }),
    baseTask({
      id: "t_needs",
      number: 7,
      title: "Guardrail pending",
      status: "needs_you",
      updatedAt: 6000,
    }),
  ];

  const projected = projectBotTasksToInbox([bot], tasks, []);
  expect(projected.map((e) => [e.taskId, e.inboxGroup])).toEqual([
    ["t_needs", "attention"],
    ["t_progress", "active"],
    ["t_waiting", "active"],
    ["t_done_unread", "done"],
  ]);
});

test("formats settled card collapsed line for same device vs another device", () => {
  const card: BotDecisionCardView = {
    id: "card_1",
    botId: "bot_1",
    taskId: "task_43",
    taskNumber: 43,
    kind: "guardrail",
    status: "answered",
    version: 2,
    payload: {
      taskId: "task_43",
      taskNumber: 43,
      title: "migration 0312",
      ruleId: "merge_main",
      ruleLabel: "No unapproved merge to main branch",
      actionCommand: "git merge main",
    },
    answer: { decision: "approve" },
    answeredBy: "iPhone",
    createdAt: 1000,
    updatedAt: 2000,
    settledAt: 2000,
  };

  const elsewhere = formatDecisionResolvedLine(card, "MacBook Pro");
  expect(elsewhere).toEqual({ text: "Approved on iPhone", elsewhere: true });

  const local = formatDecisionResolvedLine(card, "iPhone");
  expect(local.elsewhere).toBe(false);
  expect(local.text).toContain("You approved");
});

test("the default guardrails are enabled and cannot be delegated", () => {
  const guardrails = createDefaultBotGuardrails();
  expect(guardrails.map(({ id }) => id)).toEqual(["merge_main", "signin_2fa", "max_run_duration"]);
  expect(guardrails.every(({ enabled, nonDelegable }) => enabled && nonDelegable)).toBe(true);
});

test("formats delivery elapsed time and the materials summary", () => {
  expect(formatDeliveryElapsed(18 * 60 * 1000)).toBe("18m elapsed");
  expect(formatDeliveryElapsed(400)).toBe("1s elapsed");
  expect(formatDeliveryElapsed(125 * 60 * 1000)).toBe("2h 5m elapsed");
  expect(formatDeliveryMaterialsSummary({ media: [] })).toBe("");
});

test("default responder issues bot_update_memory tool calls for remember requests", () => {
  const responder = createDefaultBotResponder();
  const step1 = responder({
    systemPrompt: "<soul>\n# Nova\n</soul>",
    messages: [{ role: "user", text: "Remember: always prefer vitest" }],
    toolNames: ["bot_update_memory", "bot_read_materials"],
  });
  if (step1.kind !== "tool_call") {
    throw new Error("Expected tool_call step");
  }
  expect(step1.name).toBe("bot_update_memory");
  expect(step1.args["entry"]).toBe("always prefer vitest");

  const step2 = responder({
    systemPrompt: "<soul>\n# Nova\n</soul>",
    messages: [
      { role: "user", text: "Remember: always prefer vitest" },
      { role: "toolResult", toolName: "bot_update_memory", text: "Updated MEMORY.md" },
    ],
    toolNames: ["bot_update_memory"],
  });
  expect(step2.kind).toBe("text");
});
