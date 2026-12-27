import { expect, test } from "vitest";

import {
  BOT_CONVERSATION_STARTERS,
  botConversationItemSchema,
  botDecisionCardViewSchema,
  buildNewBotCreateRequest,
  buildOpeningAssistantMessage,
  createDefaultBotGuardrails,
  DEFAULT_GUARDRAILS_SUMMARY,
  DEFAULT_NEW_BOT_AVATAR,
  DEFAULT_NEW_BOT_NAME,
  formatBotCreatedNotice,
  formatDecisionResolvedLine,
  isBotFirstMessageState,
  MAX_BOT_DOCUMENT_CHARS,
  type BotConversationItem,
  type BotDecisionCardView,
} from "./contract.ts";
import { createDefaultBotResponder } from "./testing/index.ts";

test("first-message contract: canonical starters, guardrails summary, created notice, and state detection", () => {
  expect(BOT_CONVERSATION_STARTERS).toEqual([
    "Take issues assigned to me and open PRs with evidence",
    "Watch Sentry and fix new errors on a branch",
    "Review PRs against their checklist",
  ]);
  expect(DEFAULT_GUARDRAILS_SUMMARY).toBe(
    "Two guardrails are on by default: merging to main needs your approval, and stop at login or 2FA.",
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
      conversationId: "bot_1",
      seq: 1,
      code: "created",
      text: "Just created · running on MacBook Pro",
      createdAt: 1000,
    },
    {
      kind: "assistant_message",
      id: "a1",
      botId: "bot_1",
      conversationId: "bot_1",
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
          conversationId: "bot_1",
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
          source: { kind: "trusted_device" as const },
          id: "u1",
          botId: "bot_1",
          conversationId: "bot_1",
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

test("formats settled card collapsed line for same device vs another device", () => {
  const card: BotDecisionCardView = {
    id: "card_1",
    botId: "bot_1",
    conversationId: "bot_1",
    kind: "guardrail",
    status: "answered",
    version: 2,
    payload: {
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
  expect(guardrails.map(({ id }) => id)).toEqual(["merge_main", "signin_2fa"]);
  expect(guardrails.every(({ enabled, nonDelegable }) => enabled && nonDelegable)).toBe(true);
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

test("a chat account stays visible on the owner's message and answer", () => {
  const source = { kind: "chat_account", label: "Direct chat" };
  const common = { id: "u1", botId: "bot_1", conversationId: "bot_1", createdAt: 1000 };
  const item = {
    ...common,
    kind: "user_message",
    seq: 1,
    turnId: "t1",
    text: "Tell me",
    quote: "Other words",
    source,
  };
  expect(botConversationItemSchema.parse(item)).toEqual(item);
  const card = botDecisionCardViewSchema.parse({
    ...common,
    kind: "question",
    status: "answered",
    version: 2,
    updatedAt: 2000,
    payload: {
      title: "Which?",
      prompt: "Choose",
      options: [],
      allowFreeText: true,
      answerableOn: "typing",
    },
    answer: { kind: "text", text: "This one", source },
    answeredBy: "Direct chat",
  });
  expect(card).toMatchObject({ payload: { answerableOn: "typing" }, answer: { source } });
  expect(formatDecisionResolvedLine(card).text).toContain("via \u2068Direct chat\u2069");
});

test("an Outside proposal keeps its draft and origin on the owner's Question", () => {
  const card = {
    id: "card_1",
    botId: "bot_1",
    conversationId: "group_1",
    kind: "question",
    status: "pending",
    version: 1,
    createdAt: 1000,
    updatedAt: 1000,
    origin: { conversationId: "group_1", title: "#eng", sourceLabel: "Telegram", speaker: "Mei" },
    payload: {
      title: "Fix login",
      prompt: "Proposed Task",
      answerableOn: "trusted_device",
      allowFreeText: false,
      options: [
        { key: "start", label: "Start" },
        { key: "decline", label: "Don't start" },
      ],
      proposal: { description: "Fix the redirect", checklist: ["Sign in twice"] },
    },
  };
  expect(botDecisionCardViewSchema.parse(card)).toEqual(card);
  expect(
    botDecisionCardViewSchema.safeParse({
      ...card,
      payload: { ...card.payload, answerableOn: "typing" },
    }).success,
  ).toBe(false);
});
