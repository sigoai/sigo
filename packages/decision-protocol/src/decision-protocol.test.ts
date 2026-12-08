import { openNodeSqliteStore, runNamespaceMigrations } from "@sigo/sqlite-store";
import { describe, expect, test } from "vitest";
import { z } from "zod";

import {
  computeIntentHash,
  createDecisionCardMigrationSet,
  createDecisionCardStore,
  createDecisionKindRegistry,
  defineDecisionKind,
} from "./index.ts";

const approvalKind = defineDecisionKind({
  kind: "test.approval",
  payloadSchema: z.object({
    action: z.string().min(1),
    target: z.string().min(1),
  }),
  answerSchema: z.object({
    approved: z.boolean(),
    note: z.string().optional(),
  }),
  defaultTtlMs: 60_000,
});

const choiceKind = defineDecisionKind({
  kind: "test.choice",
  payloadSchema: z.object({
    options: z.array(z.string().min(1)).min(1),
  }),
  answerSchema: z.object({
    selected: z.string().min(1),
  }),
  validateAnswer(payload, answer) {
    return payload.options.includes(answer.selected)
      ? { ok: true }
      : { ok: false, reason: `Unknown option: ${answer.selected}` };
  },
});

function setupStore() {
  const sqlite = openNodeSqliteStore(":memory:");
  runNamespaceMigrations(sqlite, [
    createDecisionCardMigrationSet({ namespace: "bots", prefix: "bot_" }),
  ]);
  const registry = createDecisionKindRegistry();
  registry.register(approvalKind);
  registry.register(choiceKind);
  const cards = createDecisionCardStore({
    store: sqlite,
    tablePrefix: "bot_",
    registry,
  });
  return { sqlite, registry, cards };
}

describe("@sigo/decision-protocol", () => {
  test("deduplicates pending cards by (scopeId, intentHash) and enforces deterministic hashing", () => {
    const { sqlite, cards } = setupStore();
    try {
      const hashA = computeIntentHash({ target: "main", action: "merge" });
      const hashB = computeIntentHash({ action: "merge", target: "main" });
      expect(hashA).toBe(hashB);

      const first = cards.create({
        scopeId: "bot-1",
        kind: "test.approval",
        intentHash: hashA,
        payload: { action: "merge", target: "main" },
        now: 1_000,
      });
      expect(first.created).toBe(true);
      expect(first.card.status).toBe("pending");
      expect(first.card.version).toBe(1);
      expect(first.card.expiresAt).toBe(61_000);

      // Duplicate intent within same scope returns existing pending card.
      const dup = cards.create({
        scopeId: "bot-1",
        kind: "test.approval",
        intentHash: hashB,
        payload: { action: "merge", target: "main" },
        now: 2_000,
      });
      expect(dup.created).toBe(false);
      expect(dup.card.id).toBe(first.card.id);

      // Different scope creates a distinct card.
      const otherScope = cards.create({
        scopeId: "bot-2",
        kind: "test.approval",
        intentHash: hashA,
        payload: { action: "merge", target: "main" },
        now: 2_000,
      });
      expect(otherScope.created).toBe(true);
      expect(otherScope.card.id).not.toBe(first.card.id);
    } finally {
      sqlite.close();
    }
  });

  test("enforces optimistic CAS transitions, payload/answer validation, and superseding", () => {
    const { sqlite, cards } = setupStore();
    try {
      const created = cards.create({
        scopeId: "bot-1",
        kind: "test.choice",
        intentHash: computeIntentHash({ q: "deploy-env" }),
        payload: { options: ["staging", "production"] },
        now: 10_000,
      });

      // Invalid answer rejected by custom validator without changing status.
      const invalid = cards.answer({
        id: created.card.id,
        expectedVersion: 1,
        answer: { selected: "dev" },
        answeredBy: "device-a",
        now: 10_500,
      });
      expect(invalid).toMatchObject({ ok: false, reason: "invalid_answer" });

      // Stale expectedVersion fails with conflict.
      const conflict = cards.answer({
        id: created.card.id,
        expectedVersion: 99,
        answer: { selected: "staging" },
        answeredBy: "device-a",
        now: 11_000,
      });
      expect(conflict).toMatchObject({ ok: false, reason: "conflict" });

      // Valid CAS answer transitions pending -> answered and increments version.
      const settled = cards.answer({
        id: created.card.id,
        expectedVersion: 1,
        answer: { selected: "staging" },
        answeredBy: "device-a",
        now: 12_000,
      });
      expect(settled).toMatchObject({
        ok: true,
        card: {
          status: "answered",
          version: 2,
          answeredBy: "device-a",
          answer: { selected: "staging" },
        },
      });

      // Second answer attempt returns already_settled (preventing double-settlement).
      const replay = cards.answer({
        id: created.card.id,
        expectedVersion: 1,
        answer: { selected: "production" },
        answeredBy: "device-b",
        now: 12_100,
      });
      expect(replay).toMatchObject({ ok: false, reason: "already_settled" });

      // Superseding a pending card transitions pending -> superseded and frees intentHash for reuse.
      const intent = computeIntentHash({ action: "push", rev: 1 });
      const cardA = cards.create({
        scopeId: "bot-1",
        kind: "test.approval",
        intentHash: intent,
        payload: { action: "push", target: "origin" },
        now: 13_000,
      });
      const superseded = cards.supersede({
        id: cardA.card.id,
        expectedVersion: 1,
        supersededBy: "card-replacement",
        now: 14_000,
      });
      expect(superseded).toMatchObject({
        ok: true,
        card: { status: "superseded", supersededBy: "card-replacement" },
      });

      const cardB = cards.create({
        scopeId: "bot-1",
        kind: "test.approval",
        intentHash: intent,
        payload: { action: "push", target: "origin" },
        now: 15_000,
      });
      expect(cardB.created).toBe(true);
      expect(cardB.card.id).not.toBe(cardA.card.id);
    } finally {
      sqlite.close();
    }
  });

  test("expires overdue cards on answer, expireDue, and crash-recovery hooks", () => {
    const { sqlite, cards } = setupStore();
    try {
      const shortLived = cards.create({
        scopeId: "bot-1",
        kind: "test.approval",
        intentHash: computeIntentHash({ step: "short" }),
        payload: { action: "run", target: "ci" },
        expiresAt: 5_000,
        now: 1_000,
      });
      const longLived = cards.create({
        scopeId: "bot-1",
        kind: "test.approval",
        intentHash: computeIntentHash({ step: "long" }),
        payload: { action: "run", target: "release" },
        expiresAt: 50_000,
        now: 1_000,
      });
      const answerLate = cards.create({
        scopeId: "bot-1",
        kind: "test.approval",
        intentHash: computeIntentHash({ step: "late" }),
        payload: { action: "run", target: "late" },
        expiresAt: 4_000,
        now: 1_000,
      });

      // Answering after expiresAt auto-expires instead of accepting a stale decision.
      const lateResult = cards.answer({
        id: answerLate.card.id,
        expectedVersion: 1,
        answer: { approved: true },
        answeredBy: "device-a",
        now: 4_500,
      });
      expect(lateResult).toMatchObject({
        ok: false,
        reason: "expired",
        current: { status: "expired" },
      });

      // Crash recovery expires overdue pending cards and replays live pending cards.
      const expiredSeen: string[] = [];
      const pendingSeen: string[] = [];
      const summary = cards.recoverPending(10_000, {
        onExpired: (card) => expiredSeen.push(card.id),
        onPending: (card) => pendingSeen.push(card.id),
      });

      expect(summary.expired.map((card) => card.id)).toEqual([shortLived.card.id]);
      expect(summary.pending.map((card) => card.id)).toEqual([longLived.card.id]);
      expect(expiredSeen).toEqual([shortLived.card.id]);
      expect(pendingSeen).toEqual([longLived.card.id]);
    } finally {
      sqlite.close();
    }
  });

  test("participates in external single-transaction commits across tables", () => {
    const sqlite = openNodeSqliteStore(":memory:");
    try {
      runNamespaceMigrations(sqlite, [
        createDecisionCardMigrationSet({ namespace: "bots", prefix: "bot_" }),
        {
          namespace: "routines",
          prefix: "routine_",
          migrations: [
            {
              version: 1,
              name: "init_routines",
              sql: "CREATE TABLE routine_state (id TEXT PRIMARY KEY, enabled INTEGER NOT NULL);",
            },
          ],
        },
      ]);
      const registry = createDecisionKindRegistry();
      registry.register(approvalKind);
      const cards = createDecisionCardStore({ store: sqlite, tablePrefix: "bot_", registry });

      const created = cards.create({
        scopeId: "bot-1",
        kind: "test.approval",
        intentHash: computeIntentHash({ routine: "r1" }),
        payload: { action: "enable", target: "r1" },
        now: 1_000,
      });

      expect(() =>
        sqlite.transaction((tx) => {
          const settled = cards.answer(
            {
              id: created.card.id,
              expectedVersion: 1,
              answer: { approved: true },
              answeredBy: "owner",
              now: 2_000,
            },
            tx,
          );
          expect(settled.ok).toBe(true);
          tx.run("INSERT INTO routine_state (id, enabled) VALUES (?, ?)", "r1", 1);
          throw new Error("rollback both");
        }),
      ).toThrow("rollback both");

      // Card remained pending because the shared transaction rolled back.
      expect(cards.get(created.card.id)?.status).toBe("pending");
      expect(sqlite.get("SELECT id FROM routine_state WHERE id = ?", "r1")).toBeUndefined();
    } finally {
      sqlite.close();
    }
  });
});
