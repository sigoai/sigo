import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { hasUntrustedContentWrapper } from "@sigo/bot-tooling";
import {
  encodeBase64,
  sealWebhookPayload,
  type SealedWebhookDelivery,
} from "@sigo/cloud-environments/contract";
import { openNodeSqliteStore, runNamespaceMigrations } from "@sigo/sqlite-store";
import { afterEach, describe, expect, test } from "vitest";

import {
  createRoutineService,
  createRoutinesToolPack,
  createRoutineStore,
  createRoutineVault,
  ROUTINE_MIGRATIONS,
  type ConditionReading,
  type RoutineViewResult,
} from "../server.ts";

const tempDirs: string[] = [];

function createTestEnv(initialNow = 1_700_000_000_000) {
  const dir = mkdtempSync(join(tmpdir(), "sigo-routines-test-"));
  tempDirs.push(dir);
  const dbPath = join(dir, "bots.sqlite");
  const sqlite = openNodeSqliteStore(dbPath, { privateDir: true });
  runNamespaceMigrations(sqlite, [ROUTINE_MIGRATIONS]);
  const vault = createRoutineVault(randomBytes(32));
  const store = createRoutineStore({ sqlite, vault, environmentId: "env-test-1" });

  let now = initialNow;
  let botBusy = false;
  let quotaExhausted = false;
  let failNextExecute = false;
  let currentReading: ConditionReading = {
    value: 3,
    fingerprint: "3",
    summary: "3 open errors",
    checkedAt: now,
  };

  const executedTurns: Array<{
    botId: string;
    routineId: string;
    operationId: string;
    modelSlot: string;
    view: RoutineViewResult;
    triggerSummary: string;
  }> = [];
  const pushedNotifications: Array<{ botId: string; routineId: string; triggerSummary: string }> =
    [];
  const quotaEvents: Array<{ subscriptionKey: string; routineId: string; entityKey: string }> = [];
  const openedCards: Array<{ cardId: string; botId: string; proposalId: string; title: string }> =
    [];
  const expiredCards: Array<{ cardId: string; staleReason: string }> = [];

  const service = createRoutineService({
    store,
    now: () => now,
    defaultHooksOrigin: () => "https://hooks.sigo.sh",
    execution: {
      loadRoutineContext: () => ({
        botActive: true,
        botBusy,
        soul: "# Nova\nStay concise.",
        memory: "- Always check P0 first.",
        activeDecisions: [],
        recentUserMessages: [{ seq: 1, text: "Watch Sentry errors", createdAt: now - 1000 }],
        skillCatalogPrompt: "- /sentry-hotfix: Patch Sentry alerts",
      }),
      executeRoutineTurn: async ({ botId, routine, view, operationId, triggerSummary }) => {
        if (failNextExecute) {
          failNextExecute = false;
          throw new Error("Simulated Runtime crash during routine execution");
        }
        executedTurns.push({
          botId,
          routineId: routine.id,
          operationId,
          modelSlot: routine.modelSlot,
          view,
          triggerSummary,
        });
        return {
          executed: true,
          turnId: `turn_${executedTurns.length}`,
          outputText: `Handled ${routine.name} (#${executedTurns.length})`,
        };
      },
      onNotifyRoutineHit: ({ botId, routine, triggerSummary }) => {
        pushedNotifications.push({ botId, routineId: routine.id, triggerSummary });
      },
    },
    connectorConditions: {
      readConnectorCondition: async () => ({ ...currentReading, checkedAt: now }),
    },
    quota: {
      checkSlotQuota: () =>
        quotaExhausted
          ? { exhausted: true, subscriptionKey: "cli:claude-code" }
          : { exhausted: false },
      enqueueQuotaEvent: (evt) => {
        quotaEvents.push({
          subscriptionKey: evt.subscriptionKey,
          routineId: evt.routineId,
          entityKey: evt.entityKey,
        });
      },
    },
    onOpenAutomationSettingCard: ({ botId, proposalId, payload }) => {
      const cardId = `card_${openedCards.length + 1}`;
      openedCards.push({ cardId, botId, proposalId, title: payload.title });
      return { cardId };
    },
    onExpireStaleProposalCard: ({ cardId, staleReason }) => {
      expiredCards.push({ cardId, staleReason });
    },
  });

  return {
    dir,
    dbPath,
    sqlite,
    store,
    service,
    getNow: () => now,
    advance: (ms: number) => {
      now += ms;
    },
    setBotBusy: (busy: boolean) => {
      botBusy = busy;
    },
    setQuotaExhausted: (exhausted: boolean) => {
      quotaExhausted = exhausted;
    },
    setFailNextExecute: (fail: boolean) => {
      failNextExecute = fail;
    },
    setReading: (value: number) => {
      currentReading = {
        value,
        fingerprint: String(value),
        summary: `${value} open errors`,
        checkedAt: now,
      };
    },
    executedTurns,
    pushedNotifications,
    quotaEvents,
    openedCards,
    expiredCards,
  };
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("RoutineService end-to-end behavior", () => {
  test("Schedule routine exposes getNextScheduledWakeAt, executes on due tick, and honors push Cooldown & Bot mute without suppressing execution", async () => {
    const env = createTestEnv(1_700_000_000_000);
    const { routine } = await env.service.createRoutine({
      botId: "bot_alpha",
      name: "Hourly standup",
      instructions: "Summarize recent changes.",
      trigger: { kind: "schedule", scheduleKind: "interval", intervalMs: 60_000 },
      modelSlot: "routineCheap",
      cooldownMs: 180_000, // 3 minutes push cooldown
    });

    expect(env.service.getNextScheduledWakeAt()).toBe(1_700_000_060_000);

    // Tick 1 at +60s -> executes AND sends push notification.
    env.advance(60_000);
    await env.service.tickDueSchedules();
    expect(env.executedTurns).toHaveLength(1);
    expect(env.executedTurns[0]?.modelSlot).toBe("routineCheap");
    expect(env.pushedNotifications).toHaveLength(1);

    // Tick 2 at +120s (within 180s cooldown) -> STILL executes in conversation, push suppressed!
    env.advance(60_000);
    await env.service.tickDueSchedules();
    expect(env.executedTurns).toHaveLength(2);
    expect(env.pushedNotifications).toHaveLength(1);
    const outputsAfter2 = env.service.listRecentOutputs(routine.id, 3);
    expect(outputsAfter2[0]?.pushSuppressedReason).toBe("cooldown");

    // Mute Bot notifications and advance past cooldown -> STILL executes, push suppressed as `bot_muted`!
    env.service.setBotNotificationsMuted("bot_alpha", true);
    env.advance(240_000);
    await env.service.tickDueSchedules();
    expect(env.executedTurns).toHaveLength(3);
    expect(env.pushedNotifications).toHaveLength(1);
    const outputsAfter3 = env.service.listRecentOutputs(routine.id, 3);
    expect(outputsAfter3[0]?.pushSuppressedReason).toBe("bot_muted");

    env.sqlite.close();
  });

  test("Condition routine makes ZERO LLM calls when not hitting, sets initial baseline without firing, enforces hysteresis, and resets baseline on wake", async () => {
    const env = createTestEnv();
    env.setReading(12); // Already above threshold 10 on creation!

    const { routine } = await env.service.createRoutine({
      botId: "bot_cond",
      name: "Sentry spike",
      instructions: "Investigate Sentry error surge.",
      trigger: {
        kind: "condition",
        source: {
          sourceKind: "connector",
          connectionId: "conn_sentry",
          toolName: "sentry_list_issues",
          args: {},
          metric: "unresolved_errors",
        },
        operator: "gte",
        threshold: 10,
        pollIntervalMs: 30_000,
      },
    });

    // 1. Creation check captures baseline=12 -> Armed, ZERO LLM calls!
    const r1 = await env.service.checkConditions({ routineId: routine.id, force: true });
    expect(r1.checked[0]?.state).toBe("armed");
    expect(r1.checked[0]?.fired).toBe(false);
    expect(env.executedTurns).toHaveLength(0);

    // Drop to 5 (below threshold) -> Armed, ZERO LLM calls.
    env.setReading(5);
    await env.service.checkConditions({ routineId: routine.id, force: true });
    expect(env.executedTurns).toHaveLength(0);

    // Cross >= 10 -> fires ONCE!
    env.setReading(10);
    const r3 = await env.service.checkConditions({ routineId: routine.id, force: true });
    expect(r3.checked[0]?.fired).toBe(true);
    expect(r3.checked[0]?.state).toBe("triggered");
    expect(env.executedTurns).toHaveLength(1);

    // Hover in hysteresis deadband (9 > rearm 8) -> ZERO additional LLM calls.
    env.setReading(9);
    await env.service.checkConditions({ routineId: routine.id, force: true });
    env.setReading(11);
    await env.service.checkConditions({ routineId: routine.id, force: true });
    expect(env.executedTurns).toHaveLength(1);

    // Cross back to 8 -> re-arms without firing.
    env.setReading(8);
    const r6 = await env.service.checkConditions({ routineId: routine.id, force: true });
    expect(r6.checked[0]?.rearmed).toBe(true);
    expect(r6.checked[0]?.state).toBe("armed");
    expect(env.executedTurns).toHaveLength(1);

    // Simulate wake reset while reading is still high -> captures fresh baseline WITHOUT firing!
    env.service.resetConditionBaselinesOnWake();
    env.setReading(15);
    const rWake = await env.service.checkConditions({ routineId: routine.id, force: true });
    expect(rWake.checked[0]?.state).toBe("armed");
    expect(rWake.checked[0]?.fired).toBe(false);
    expect(env.executedTurns).toHaveLength(1);

    env.sqlite.close();
  });

  test("Webhook routine hides raw token from sqlite, opens X25519 boxes, verifies HMAC, deduplicates, expires > 5m, marks turn tainted, and coalesces bursts", async () => {
    const env = createTestEnv(1_700_000_000_000);
    const hmacSecret = "whsec_unit_test_secret";

    const created = await env.service.createRoutine({
      botId: "bot_wh",
      name: "GitHub alerts",
      instructions: "Triage incoming webhook.",
      trigger: {
        kind: "webhook",
        hmacHeader: "x-hub-signature-256",
        hmacSecret,
      },
    });

    expect(created.oneTimeWebhookUrl).toMatch(/^https:\/\/hooks\.sigo\.sh\/wh\/wh_/);
    const rawToken = (created.oneTimeWebhookUrl ?? "").split("/wh/")[1] ?? "";
    expect(rawToken.length).toBeGreaterThan(8);
    expect(created.routine.trigger.kind).toBe("webhook");
    if (created.routine.trigger.kind !== "webhook") throw new Error("Expected webhook");
    expect(created.routine.trigger.maskedUrl).toBe("https://hooks.sigo.sh/wh/••••••••");
    expect(created.routine.trigger.hasHmacSecret).toBe(true);

    // Reloading routine never returns raw token; raw SQLite bytes never contain raw token or HMAC secret.
    const rawDb = readFileSync(env.dbPath);
    expect(rawDb.includes(Buffer.from(rawToken))).toBe(false);
    expect(rawDb.includes(Buffer.from(hmacSecret))).toBe(false);

    const meta = env.service.getWebhookEndpointPublicMeta(created.routine.id)!;
    const makeSealed = async (opts: {
      deliveryId?: string;
      receivedAt?: number;
      body: string;
      headers?: Record<string, string>;
      sign?: boolean;
    }): Promise<SealedWebhookDelivery> => {
      const bodyBytes = Buffer.from(opts.body, "utf8");
      const headers: Record<string, string> = {
        "content-type": "application/json",
        ...opts.headers,
      };
      if (opts.sign !== false) {
        headers["x-hub-signature-256"] =
          `sha256=${createHmac("sha256", hmacSecret).update(bodyBytes).digest("hex")}`;
      }
      const box = await sealWebhookPayload({
        ingressPublicKey: meta.ingressPublicKey,
        routeId: meta.routeId,
        payload: {
          method: "POST",
          path: "/wh/redacted",
          query: "",
          headers,
          bodyBase64: encodeBase64(new Uint8Array(bodyBytes)),
          receivedAt: opts.receivedAt ?? env.getNow(),
        },
      });
      return {
        deliveryId: opts.deliveryId ?? randomUUID(),
        routeId: meta.routeId,
        botId: "bot_wh",
        receivedAt: opts.receivedAt ?? env.getNow(),
        box,
      };
    };

    // 1. Expired delivery (> 5 minutes old) -> rejected as expired, zero turns.
    const expiredRes = await env.service.ingestSealedWebhook(
      await makeSealed({
        body: '{"event":"old"}',
        receivedAt: env.getNow() - 6 * 60 * 1000,
      }),
    );
    expect(expiredRes.outcome).toBe("expired");
    expect(env.executedTurns).toHaveLength(0);

    // 2. Bad HMAC signature -> rejected fail-closed, zero turns.
    const badHmacRes = await env.service.ingestSealedWebhook(
      await makeSealed({
        body: '{"event":"forged"}',
        sign: false,
        headers: { "x-hub-signature-256": "sha256=" + "0".repeat(64) },
      }),
    );
    expect(badHmacRes.outcome).toBe("rejected_hmac");
    expect(env.executedTurns).toHaveLength(0);

    // 3. Valid sealed webhook -> decrypted, wrapped with untrusted nonce fence, marks turn tainted!
    const validRes = await env.service.ingestSealedWebhook(
      await makeSealed({
        body: '{"alert":"checkout-500"}',
        headers: { "x-github-delivery": "gh-delivery-101" },
      }),
    );
    expect(validRes.outcome).toBe("processed");
    expect(env.executedTurns).toHaveLength(1);
    expect(env.executedTurns[0]?.view.tainted).toBe(true);
    expect(hasUntrustedContentWrapper(env.executedTurns[0]?.view.promptText ?? "")).toBe(true);

    // 4. Retry with same provider delivery header -> deduplicated!
    const dupRes = await env.service.ingestSealedWebhook(
      await makeSealed({
        body: '{"alert":"checkout-500"}',
        headers: { "x-github-delivery": "gh-delivery-101" },
      }),
    );
    expect(dupRes.outcome).toBe("duplicate");
    expect(env.executedTurns).toHaveLength(1);

    // 5. Burst of 4 deliveries while Bot is busy -> coalesced into 1 queued entry -> flushed as 1 consolidated turn!
    env.setBotBusy(true);
    for (let i = 1; i <= 4; i += 1) {
      const res = await env.service.ingestSealedWebhook(
        await makeSealed({
          body: JSON.stringify({ alert: `burst-${i}` }),
          headers: { "x-github-delivery": `burst-evt-${i}` },
        }),
      );
      expect(res.outcome).toBe("coalesced");
      expect(res.coalescedCount).toBe(i);
    }
    expect(env.executedTurns).toHaveLength(1);

    env.setBotBusy(false);
    const flushed = await env.service.flushCoalescedDeliveries(created.routine.id);
    expect(flushed).toBe(1);
    expect(env.executedTurns).toHaveLength(2);
    expect(env.executedTurns[1]?.triggerSummary).toContain("4 coalesced deliveries");
    expect(env.executedTurns[1]?.view.tainted).toBe(true);

    // 6. Burst while paused on quota -> enqueues into quota coalescer!
    env.setQuotaExhausted(true);
    const qRes = await env.service.ingestSealedWebhook(
      await makeSealed({
        body: '{"alert":"quota-hit"}',
        headers: { "x-github-delivery": "quota-evt-1" },
      }),
    );
    expect(qRes.outcome).toBe("coalesced");
    expect(env.quotaEvents).toHaveLength(1);
    expect(env.quotaEvents[0]?.routineId).toBe(created.routine.id);

    env.sqlite.close();
  });

  test("BotToolPack proposals require SettingsCard confirmation and reject stale concurrent edits via version CAS", async () => {
    const env = createTestEnv();
    const pack = createRoutinesToolPack(env.service);
    const createTool = pack.tools.find((t) => t.name === "propose_routine_create")!;
    const updateTool = pack.tools.find((t) => t.name === "propose_routine_update")!;
    const listTool = pack.tools.find((t) => t.name === "list_routines")!;

    // Bot proposes creating a Webhook routine -> routine NOT created until confirmed!
    const createRes = await createTool.execute(
      {
        name: "Deploy watcher",
        instructions: "Report deploy status.",
        trigger: { kind: "webhook" },
      },
      { botId: "bot_prop", callId: "tc_1", taskId: "task_1", tainted: false, now: env.getNow },
    );
    expect(createRes.text).toContain("Settings card");
    expect(env.service.listRoutines("bot_prop")).toHaveLength(0);
    expect(env.openedCards).toHaveLength(1);

    // Confirm card -> creates routine and stages one-time webhook URL once!
    const cardId1 = env.openedCards[0]?.cardId ?? "";
    const applied1 = await env.service.applyProposalByCardId(cardId1);
    expect(applied1.ok).toBe(true);
    expect(env.service.listRoutines("bot_prop")).toHaveLength(1);
    const claimed1 = env.service.claimProposalWebhookUrl(cardId1);
    expect(claimed1.oneTimeWebhookUrl).toMatch(/^https:\/\/hooks\.sigo\.sh\/wh\/wh_/);
    // Second claim returns null (shown strictly once).
    expect(env.service.claimProposalWebhookUrl(cardId1).oneTimeWebhookUrl).toBeNull();

    const routine = env.service.listRoutines("bot_prop")[0];
    if (!routine) throw new Error("Expected created routine");
    const listed = await listTool.execute(
      {},
      { botId: "bot_prop", callId: "tc_2", taskId: "task_2", tainted: false, now: env.getNow },
    );
    expect(listed.text).toContain("Deploy watcher");
    const claimedToken = (claimed1.oneTimeWebhookUrl ?? "").split("/wh/")[1] ?? "";
    expect(listed.text).not.toContain(claimedToken);

    // Bot proposes updating v1 -> opens cardId2.
    await updateTool.execute(
      { routineId: routine.id, name: "Deploy watcher v2 (Bot)" },
      { botId: "bot_prop", callId: "tc_3", taskId: "task_3", tainted: false, now: env.getNow },
    );
    const cardId2 = env.openedCards[1]?.cardId ?? "";

    // User concurrently edits the same routine in Bot settings -> bumps version to v2 and invalidates proposal!
    await env.service.updateRoutine({
      routineId: routine.id,
      name: "Deploy watcher (User edit)",
    });
    expect(env.expiredCards.some((c) => c.cardId === cardId2)).toBe(true);

    // Attempting to confirm stale cardId2 is REJECTED and does NOT overwrite user's edit!
    const staleAttempt = await env.service.applyProposalByCardId(cardId2);
    expect(staleAttempt).toMatchObject({ ok: false, reason: "stale" });
    expect(env.service.getRoutine(routine.id)?.name).toBe("Deploy watcher (User edit)");

    env.sqlite.close();
  });

  test("exportBotRoutines and importBotRoutines preserve webhook route token hashes, HMAC secrets, and regenerate destination X25519 keys for Stage 6 migration", async () => {
    const source = createTestEnv();
    const dest = createTestEnv();

    source.service.setBotNotificationsMuted("bot_mig", true);
    const wh = await source.service.createRoutine({
      botId: "bot_mig",
      name: "Migrated hook",
      instructions: "Handle webhook after migration.",
      trigger: { kind: "webhook", hmacSecret: "mig_hmac_secret", hmacHeader: "x-sig" },
    });
    const sourceMeta = source.service.getWebhookEndpointPublicMeta(wh.routine.id)!;

    const bundle = source.service.exportBotRoutines("bot_mig");
    expect(bundle.notificationsMuted).toBe(true);
    expect(bundle.routines).toHaveLength(1);
    expect(bundle.routines[0]?.webhookRoute?.routeId).toBe(sourceMeta.routeId);
    expect(bundle.routines[0]?.webhookRoute?.tokenHash).toBe(sourceMeta.tokenHash);

    const imported = await dest.service.importBotRoutines(bundle);
    expect(imported.importedCount).toBe(1);
    expect(imported.webhookRoutesToRepoint).toHaveLength(1);
    const repoint = imported.webhookRoutesToRepoint[0];
    if (!repoint) throw new Error("Expected repoint target");
    expect(repoint.routeId).toBe(sourceMeta.routeId);
    // Destination generates a fresh X25519 key pair distinct from source!
    expect(repoint.targetIngressPublicKey).not.toBe(sourceMeta.ingressPublicKey);
    expect(dest.service.isBotNotificationsMuted("bot_mig")).toBe(true);

    // Verify destination Host daemon can decrypt a webhook sealed with the repointed public key & verify HMAC!
    const bodyBytes = Buffer.from('{"migrated":true}', "utf8");
    const sig = `sha256=${createHmac("sha256", "mig_hmac_secret").update(bodyBytes).digest("hex")}`;
    const sealed = await sealWebhookPayload({
      ingressPublicKey: repoint.targetIngressPublicKey,
      routeId: repoint.routeId,
      payload: {
        method: "POST",
        path: "/wh/redacted",
        query: "",
        headers: { "x-sig": sig },
        bodyBase64: encodeBase64(new Uint8Array(bodyBytes)),
        receivedAt: dest.getNow(),
      },
    });
    const res = await dest.service.ingestSealedWebhook({
      deliveryId: randomUUID(),
      routeId: repoint.routeId,
      botId: "bot_mig",
      receivedAt: dest.getNow(),
      box: sealed,
    });
    expect(res.outcome).toBe("processed");
    expect(dest.executedTurns).toHaveLength(1);

    source.sqlite.close();
    dest.sqlite.close();
  });

  test("preserves queued and immediate webhook deliveries across execution crashes with deterministic operationIds and dedup", async () => {
    const env = createTestEnv(1_700_000_000_000);
    const created = await env.service.createRoutine({
      botId: "bot_durable",
      name: "Durable hook",
      instructions: "Handle webhook reliably.",
      trigger: { kind: "webhook" },
    });
    const meta = env.service.getWebhookEndpointPublicMeta(created.routine.id)!;

    const makeDelivery = async (deliveryId: string, headerId: string, body: string) => {
      const bytes = Buffer.from(body, "utf8");
      const box = await sealWebhookPayload({
        ingressPublicKey: meta.ingressPublicKey,
        routeId: meta.routeId,
        payload: {
          method: "POST",
          path: "/wh/redacted",
          query: "",
          headers: { "x-github-delivery": headerId },
          bodyBase64: encodeBase64(new Uint8Array(bytes)),
          receivedAt: env.getNow(),
        },
      });
      return {
        deliveryId,
        routeId: meta.routeId,
        botId: "bot_durable",
        receivedAt: env.getNow(),
        box,
      } satisfies SealedWebhookDelivery;
    };

    // 1. Coalesce a delivery while busy, then simulate a crash during flushCoalescedDeliveries.
    env.setBotBusy(true);
    const queuedDelivery = await makeDelivery("del-queued-1", "gh-q-1", '{"step":1}');
    const coalesced = await env.service.ingestSealedWebhook(queuedDelivery);
    expect(coalesced.outcome).toBe("coalesced");

    env.setBotBusy(false);
    env.setFailNextExecute(true);
    await expect(env.service.flushCoalescedDeliveries(created.routine.id)).rejects.toThrow(
      /Simulated Runtime crash/,
    );
    expect(env.executedTurns).toHaveLength(0);

    // Retry later (clock advanced): queued delivery MUST still be present and execute with deterministic operationId.
    env.advance(10_000);
    const flushed = await env.service.flushCoalescedDeliveries(created.routine.id);
    expect(flushed).toBe(1);
    expect(env.executedTurns).toHaveLength(1);
    expect(env.executedTurns[0]?.operationId).toBe("rtn_wh_del-queued-1");

    // Duplicate retry of the same provider delivery header after flush is still deduplicated.
    const dup = await env.service.ingestSealedWebhook(
      await makeDelivery("del-queued-1-retry", "gh-q-1", '{"step":1}'),
    );
    expect(dup.outcome).toBe("duplicate");
    expect(env.executedTurns).toHaveLength(1);

    // 2. Immediate delivery that crashes mid-execution stays queued and recovers on flush with the same operationId.
    env.setFailNextExecute(true);
    await expect(
      env.service.ingestSealedWebhook(
        await makeDelivery("del-imm-1", "gh-imm-1", '{"immediate":true}'),
      ),
    ).rejects.toThrow(/Simulated Runtime crash/);
    expect(env.executedTurns).toHaveLength(1);

    // Duplicate retry before recovery is still deduplicated.
    const dupDuringCrash = await env.service.ingestSealedWebhook(
      await makeDelivery("del-imm-1-dup", "gh-imm-1", '{"immediate":true}'),
    );
    expect(dupDuringCrash.outcome).toBe("duplicate");

    // Flush recovers the interrupted immediate delivery once with deterministic operationId.
    env.advance(5_000);
    const recovered = await env.service.flushCoalescedDeliveries(created.routine.id);
    expect(recovered).toBe(1);
    expect(env.executedTurns).toHaveLength(2);
    expect(env.executedTurns[1]?.operationId).toBe("rtn_wh_del-imm-1");

    // 3. Scheduled ticks use deterministic operationId tied to the scheduled due timestamp.
    const sched = await env.service.createRoutine({
      botId: "bot_durable",
      name: "Scheduled check",
      instructions: "Run scheduled check.",
      trigger: { kind: "schedule", scheduleKind: "interval", intervalMs: 60_000 },
    });
    const dueAt = sched.routine.nextRunAt!;
    env.advance(65_000); // 5 seconds late
    const schedResults = await env.service.tickDueSchedules();
    expect(schedResults).toHaveLength(1);
    expect(env.executedTurns[2]?.operationId).toBe(`rtn_sched_${sched.routine.id}_${dueAt}`);

    env.sqlite.close();
  });
});
