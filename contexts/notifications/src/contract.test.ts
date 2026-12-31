import { randomBytes, randomUUID } from "node:crypto";

import { describe, expect, test } from "vitest";

import {
  BOT_PUSH_CATEGORIES,
  PUSH_BOT_QUESTION_CATEGORY,
  PUSH_PLACEHOLDER,
  PUSH_PLACEHOLDER_BODIES,
  PUSH_REQUEST_CATEGORY,
  PUSH_UNREADABLE,
  formatBotLiveActivityText,
  liveActivityFrontSchema,
  pushAlertText,
  pushContentSchema,
  pushGatewaySendSchema,
  sealedPushMessageSchema,
  type PushContent,
} from "./contract.ts";

function baseMessage() {
  return {
    ttl: 60,
    priority: "high" as const,
    data: {
      registration: randomUUID(),
      sealed: randomBytes(64).toString("base64"),
    },
    title: "Sigo" as const,
  };
}

describe("sealedPushMessageSchema placeholder compatibility", () => {
  test("accepts both the new English placeholder and legacy Chinese placeholder", () => {
    expect(PUSH_PLACEHOLDER_BODIES).toEqual([
      "New notification. Open Sigo to view.",
      "有新提醒，打开应用查看。",
    ]);
    expect(PUSH_PLACEHOLDER).toEqual({
      title: "Sigo",
      body: "New notification. Open Sigo to view.",
    });

    for (const body of ["New notification. Open Sigo to view.", "有新提醒，打开应用查看。"]) {
      const parsed = sealedPushMessageSchema.safeParse({ ...baseMessage(), body });
      expect(parsed.success).toBe(true);
      const gatewaySend = pushGatewaySendSchema.safeParse({
        id: randomUUID(),
        device: "phone",
        message: { ...baseMessage(), body },
      });
      expect(gatewaySend.success).toBe(true);
    }
  });

  test("accepts omitted placeholder body for data-only notifications", () => {
    const parsed = sealedPushMessageSchema.safeParse(baseMessage());
    expect(parsed.success).toBe(true);
  });

  test("rejects arbitrary non-placeholder body or title strings", () => {
    for (const body of ["", "New alert", "Secret terminal output", "有新提醒"]) {
      const parsed = sealedPushMessageSchema.safeParse({ ...baseMessage(), body });
      expect(parsed.success).toBe(false);
    }
    expect(
      sealedPushMessageSchema.safeParse({
        ...baseMessage(),
        title: "Secret title",
        body: "New notification. Open Sigo to view.",
      }).success,
    ).toBe(false);
  });
});

describe("pushAlertText and unreadable copy", () => {
  const baseContent: Omit<PushContent, "state" | "message"> = {
    deliveryId: randomUUID(),
    title: "claude",
    tail: [],
    thread: "t1",
    request: null,
    collapse: null,
  };

  test("formats English fallback labels for each push state", () => {
    expect(pushAlertText({ ...baseContent, state: "blocked", message: null })).toEqual({
      title: "claude",
      body: "Needs you",
    });
    expect(pushAlertText({ ...baseContent, state: "error", message: "   " })).toEqual({
      title: "claude",
      body: "Error",
    });
    expect(pushAlertText({ ...baseContent, state: "done", message: null })).toEqual({
      title: "claude",
      body: "Done",
    });
    expect(
      pushAlertText({ ...baseContent, state: "handled", message: "ignored", tail: ["ignored"] }),
    ).toEqual({
      title: "claude",
      body: "Handled elsewhere",
    });
  });

  test("reads the terminal of a push by the name it has now and by the one it had", () => {
    const terminal = { environmentId: "env-1", coreId: "core-1", terminalId: "t1" };
    const was = { environmentId: "env-1", coreId: "core-1", address: "t1" };
    const request = { createdAt: 1, turn: 1, blockedAt: 2 };
    for (const reference of [terminal, was]) {
      expect(
        pushContentSchema.parse({
          ...baseContent,
          state: "blocked",
          message: "Force push?",
          request: { reference, ...request },
        }).request,
      ).toEqual({ reference: terminal, ...request });
      expect(
        pushContentSchema.parse({
          ...baseContent,
          state: "done",
          message: null,
          terminal: reference,
        }).terminal,
      ).toEqual(terminal);
    }
  });

  test("uses English unreadable fallback copy", () => {
    expect(PUSH_UNREADABLE).toEqual({
      title: "Sigo",
      body: "Unable to decrypt this notification. Open Sigo to re-enable notifications.",
    });
  });
});

describe("Bot push categories and Live Activity contract (SIGO-378)", () => {
  test("defines the Bot categories and allows only terminal request or Bot question categories on sealed messages", () => {
    expect(BOT_PUSH_CATEGORIES).toEqual(["guardrail", "delivery", "error", "question", "pairing"]);
    expect(
      sealedPushMessageSchema.safeParse({
        ...baseMessage(),
        categoryId: PUSH_REQUEST_CATEGORY,
      }).success,
    ).toBe(true);
    expect(
      sealedPushMessageSchema.safeParse({
        ...baseMessage(),
        categoryId: PUSH_BOT_QUESTION_CATEGORY,
      }).success,
    ).toBe(true);
    expect(
      sealedPushMessageSchema.safeParse({
        ...baseMessage(),
        categoryId: "sigo.bot.guardrail",
      }).success,
    ).toBe(false);
  });

  test("validates Bot push payload and formats alert text without exposing lock-screen actions on guardrail/delivery/error", () => {
    const parsed = pushContentSchema.parse({
      deliveryId: randomUUID(),
      state: "blocked",
      title: "Iris",
      message: "#43 Add index to orders table · Guardrail",
      tail: [
        "An index migration needs to run on production and is awaiting your approval. Open Sigo to review, then approve.",
      ],
      thread: "bot-iris",
      bot: {
        environmentId: "env-1",
        botId: "bot-iris",
        botName: "Iris",
        cardId: "card-43",
        cardVersion: 1,
        taskId: "task-43",
        taskNumber: 43,
        category: "guardrail",
      },
    });
    expect(parsed.bot?.category).toBe("guardrail");
    // A computer older than SIGO-1485 names no conversation.
    expect(parsed.bot?.conversationId).toBeUndefined();
    const inSide = { ...parsed, bot: { ...parsed.bot, conversationId: "side_refunds" } };
    expect(pushContentSchema.parse(inSide).bot?.conversationId).toBe("side_refunds");
    expect(pushAlertText(parsed)).toEqual({
      title: "Iris",
      body: "#43 Add index to orders table · Guardrail\nAn index migration needs to run on production and is awaiting your approval. Open Sigo to review, then approve.",
    });
    expect(
      pushAlertText({
        ...parsed,
        state: "handled",
      }),
    ).toEqual({
      title: "Iris",
      body: "Handled elsewhere",
    });
  });

  test("formats Bots Live Activity copy and validates optional bots counts on LiveActivityFront", () => {
    expect(formatBotLiveActivityText(3, 2)).toBe("Bots · 3 tasks running · 2 need you");
    expect(formatBotLiveActivityText(1, 1)).toBe("Bots · 1 task running · 1 needs you");
    const front = liveActivityFrontSchema.parse({
      title: "Bots",
      message: "3 tasks running · 2 need you",
      bots: { running: 3, waiting: 2 },
    });
    expect(front.bots).toEqual({ running: 3, waiting: 2 });
  });
});
