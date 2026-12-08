import { createDecipheriv, randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, test } from "vitest";

import {
  PUSH_BOT_QUESTION_CATEGORY,
  PUSH_REQUEST_CATEGORY,
  pushAssociatedData,
  pushContentSchema,
  type BotPushCategory,
} from "./contract.ts";
import {
  Notifications,
  pushMessage,
  type BotLiveActivitySummary,
  type BotPushAlert,
  type BotPushSource,
  type InboxSource,
} from "./server.ts";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function decryptEnvelope(keyBase64: string, envelope: { registration: string; sealed: string }) {
  const combined = Buffer.from(envelope.sealed, "base64");
  const iv = combined.subarray(0, 12);
  const tag = combined.subarray(combined.length - 16);
  const ciphertext = combined.subarray(12, combined.length - 16);
  const decipher = createDecipheriv("aes-256-gcm", Buffer.from(keyBase64, "base64"), iv);
  decipher.setAAD(Buffer.from(pushAssociatedData(envelope.registration)));
  decipher.setAuthTag(tag);
  const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
  return pushContentSchema.parse(JSON.parse(plaintext));
}

describe("Bot push message categories and interruption levels", () => {
  const recipient = { token: "ExponentPushToken[test-ios]", platform: "ios" as const };
  const envelope = {
    registration: randomUUID(),
    sealed: randomBytes(64).toString("base64"),
  };

  test("sets time-sensitive without lock-screen actions for guardrail, active without actions for delivery/error, and quick-reply category ONLY for question", () => {
    const guardrail = pushMessage(
      recipient,
      envelope,
      {
        state: "blocked",
        collapse: "c-guardrail",
        bot: {
          environmentId: "env-1",
          botId: "bot-1",
          botName: "Iris",
          cardId: "card-1",
          cardVersion: 1,
          category: "guardrail",
        },
      },
      1,
    );
    expect(guardrail.interruptionLevel).toBe("time-sensitive");
    expect(guardrail.categoryId).toBeUndefined();

    const question = pushMessage(
      recipient,
      envelope,
      {
        state: "blocked",
        collapse: "c-question",
        bot: {
          environmentId: "env-1",
          botId: "bot-1",
          botName: "Iris",
          cardId: "card-2",
          cardVersion: 1,
          category: "question",
          options: [
            { key: "1", label: "Fix together" },
            { key: "2", label: "Ignore for now" },
          ],
        },
      },
      2,
    );
    expect(question.interruptionLevel).toBe("time-sensitive");
    expect(question.categoryId).toBe(PUSH_BOT_QUESTION_CATEGORY);

    for (const category of ["delivery", "error"] as const satisfies readonly BotPushCategory[]) {
      const msg = pushMessage(
        recipient,
        envelope,
        {
          state: category === "error" ? "error" : "blocked",
          collapse: `c-${category}`,
          bot: {
            environmentId: "env-1",
            botId: "bot-1",
            botName: "Iris",
            cardId: `card-${category}`,
            cardVersion: 1,
            category,
          },
        },
        1,
      );
      expect(msg.interruptionLevel).toBe("active");
      expect(msg.categoryId).toBeUndefined();
    }

    // Existing terminal blocked alert still uses PUSH_REQUEST_CATEGORY.
    const terminal = pushMessage(recipient, envelope, { state: "blocked", collapse: "c-term" }, 1);
    expect(terminal.categoryId).toBe(PUSH_REQUEST_CATEGORY);
  });
});

describe("Notifications Bot alert delivery and deduplication", () => {
  test("delivers encrypted alerts for all four Bot categories, deduplicates per (bot, card), and replaces with Handled elsewhere on resolution", async () => {
    const sent: Array<{
      to: string;
      data: { registration: string; sealed: string };
      categoryId?: string;
      interruptionLevel?: string;
    }> = [];
    const server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
        if (req.url === "/--/api/v2/push/send") {
          sent.push(body as (typeof sent)[number]);
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ data: { status: "ok", id: `ticket-${sent.length}` } }));
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ data: {} }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing listener");

    const dir = mkdtempSync(join(tmpdir(), "sigo-bot-notif-"));
    tempDirs.push(dir);
    const key = randomBytes(32).toString("base64");
    const notifications = new Notifications(dir, {
      expoOrigin: `http://127.0.0.1:${address.port}`,
    });
    notifications.register("iphone-1", {
      registration: randomUUID(),
      encryptionKey: key,
      token: "ExponentPushToken[iphone-1]",
      platform: "ios",
      doneOnlyWhenAway: true,
    });

    const listeners = new Set<() => void>();
    let alerts: BotPushAlert[] = [
      {
        key: "bot:env-1:bot-iris:card-guardrail",
        category: "guardrail",
        environmentId: "env-1",
        botId: "bot-iris",
        botName: "Iris",
        cardId: "card-guardrail",
        cardVersion: 1,
        taskId: "task-43",
        taskNumber: 43,
        title: "Iris",
        message: "#43 Add index to orders table · Guardrail",
        tail: ["An index migration needs to run on production and is awaiting your approval."],
        createdAt: Date.now() + 1000,
        resolved: false,
      },
      {
        key: "bot:env-1:bot-iris:card-question",
        category: "question",
        environmentId: "env-1",
        botId: "bot-iris",
        botName: "Iris",
        cardId: "card-question",
        cardVersion: 1,
        taskId: "task-41",
        taskNumber: 41,
        title: "Iris",
        message: "#41 Safari payment button · question",
        tail: ["Also fix the occasional Chrome payment failure?"],
        options: [
          { key: "1", label: "Fix together" },
          { key: "2", label: "Ignore for now" },
        ],
        createdAt: Date.now() + 1000,
        resolved: false,
      },
      {
        key: "bot:env-1:bot-iris:card-delivery",
        category: "delivery",
        environmentId: "env-1",
        botId: "bot-iris",
        botName: "Iris",
        cardId: "card-delivery",
        cardVersion: 1,
        taskId: "task-41",
        taskNumber: 41,
        title: "Iris",
        message: "#41 Safari payment button unresponsive · delivery",
        tail: ["Fixed, all tests pass, ready for your review."],
        createdAt: Date.now() + 1000,
        resolved: false,
      },
      {
        key: "bot:env-1:bot-sentry:card-error",
        category: "error",
        environmentId: "env-1",
        botId: "bot-sentry",
        botName: "Sentry on-call",
        cardId: "card-error",
        cardVersion: 1,
        taskId: "task-44",
        taskNumber: 44,
        title: "Sentry on-call",
        message: "#44 investigate Sentry #88190 · failed",
        tail: ["Cannot reach the staging database, stopped."],
        createdAt: Date.now() + 1000,
        resolved: false,
      },
    ];
    const botSource: BotPushSource = {
      listAlerts: () => alerts,
      liveActivity: (): BotLiveActivitySummary => ({ running: 3, waiting: 2 }),
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };
    const inboxSource: InboxSource = {
      current: () => ({
        inbox: { entries: [], fallback: null },
        resolve: () => ({ status: "handled" as const }),
        origin: "event",
      }),
      subscribe: () => () => undefined,
    };

    const controller = new AbortController();
    const loop = notifications.run(
      inboxSource,
      () => ["iphone-1"],
      {
        viewing: () => false,
        away: () => true,
        tail: async () => [],
        bots: botSource,
      },
      controller.signal,
    );

    const deadline = Date.now() + 5000;
    while (sent.length < 4 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }

    expect(sent).toHaveLength(4);
    const decrypted = sent.map((item) => ({
      wire: item,
      content: decryptEnvelope(key, item.data),
    }));

    const byCat = new Map(decrypted.map((item) => [item.content.bot?.category, item]));
    expect(byCat.get("guardrail")?.wire.interruptionLevel).toBe("time-sensitive");
    expect(byCat.get("guardrail")?.wire.categoryId).toBeUndefined();
    expect(byCat.get("question")?.wire.interruptionLevel).toBe("time-sensitive");
    expect(byCat.get("question")?.wire.categoryId).toBe(PUSH_BOT_QUESTION_CATEGORY);
    expect(byCat.get("question")?.content.bot?.options).toHaveLength(2);
    expect(byCat.get("delivery")?.wire.interruptionLevel).toBe("active");
    expect(byCat.get("delivery")?.wire.categoryId).toBeUndefined();
    expect(byCat.get("error")?.wire.interruptionLevel).toBe("active");
    expect(byCat.get("error")?.wire.categoryId).toBeUndefined();

    // Resolving the guardrail card sends a single "Handled elsewhere" replacement.
    alerts = alerts.map((alert) =>
      alert.cardId === "card-guardrail" ? Object.assign({}, alert, { resolved: true }) : alert,
    );
    for (const listener of listeners) listener();

    const withdrawDeadline = Date.now() + 5000;
    while (sent.length < 5 && Date.now() < withdrawDeadline) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    expect(sent).toHaveLength(5);
    const fifth = sent[4];
    expect(fifth).toBeDefined();
    if (!fifth) return;
    const replacement = decryptEnvelope(key, fifth.data);
    expect(replacement.state).toBe("handled");
    expect(replacement.bot?.cardId).toBe("card-guardrail");

    controller.abort();
    await loop;
    notifications.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
});
