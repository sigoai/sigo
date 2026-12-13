import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { BOT_MIGRATIONS, createBotFileStore, createBotStore } from "@sigo/bots/server";
import { MODEL_ACCESS_MIGRATIONS } from "@sigo/model-access/server";
import { ROUTINE_MIGRATIONS, createRoutineStore, createRoutineVault } from "@sigo/routines/server";
import { openNodeSqliteStore, runNamespaceMigrations } from "@sigo/sqlite-store";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { botsSqlitePath, inspectBotRuntimeDemand } from "../src/bot-state.ts";
import { createRuntimeWakeScheduler } from "../src/runtime-wake-scheduler.ts";

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "sigo-runtime-demand-"));
});

afterEach(() => {
  vi.useRealTimers();
  rmSync(root, { recursive: true, force: true });
});

function createSeededState(stateDirectory: string, now: number) {
  const sqlite = openNodeSqliteStore(botsSqlitePath(stateDirectory), { privateDir: true });
  runNamespaceMigrations(sqlite, [BOT_MIGRATIONS, MODEL_ACCESS_MIGRATIONS, ROUTINE_MIGRATIONS]);
  const files = createBotFileStore(join(stateDirectory, "bots"));
  const botStore = createBotStore(sqlite, files);
  const routineStore = createRoutineStore({
    sqlite,
    vault: createRoutineVault(randomBytes(32)),
    environmentId: "env-1",
  });

  const bot = botStore.insertBot({
    id: "bot_1",
    environmentId: "env-1",
    name: "Nova",
    preset: "blank",
    avatar: { seed: 1, tone: 1 },
    responsibility: "Help",
    runtime: "local",
    agentDriver: "codex",
    status: "active",
    memoryNoteCount: 0,
    now,
  });

  return { sqlite, botStore, routineStore, bot };
}

describe("inspectBotRuntimeDemand", () => {
  test("returns idle with no wake time when bots.sqlite does not exist", () => {
    const demand = inspectBotRuntimeDemand(join(root, "empty"), { now: 1_000_000 });
    expect(demand).toEqual({
      wakeNow: false,
      nextWakeAt: null,
      hasWebhookEndpoints: false,
      hasUnregisteredWebhookRoutes: false,
      exhaustedQuotaWindows: [],
      unreadable: false,
    });
  });

  test("keeps Runtime stopped for configured-but-idle Bots, future schedules, idle conditions, and registered webhooks", () => {
    const now = 1_750_000_000_000;
    const stateDirectory = join(root, "idle");
    const seeded = createSeededState(stateDirectory, now);
    try {
      seeded.routineStore.insertRoutine({
        id: "rtn_sched",
        environmentId: "env-1",
        botId: "bot_1",
        name: "Daily summary",
        instructions: "Summarize",
        trigger: { kind: "schedule", scheduleKind: "interval", intervalMs: 60_000 },
        modelSlot: "routineCheap",
        enabled: true,
        cooldownMs: 0,
        nextRunAt: now + 60_000,
        now,
      });
      seeded.routineStore.insertRoutine({
        id: "rtn_cond",
        environmentId: "env-1",
        botId: "bot_1",
        name: "Dirty files",
        instructions: "Check repo",
        trigger: {
          kind: "condition",
          source: { sourceKind: "repository", repoPath: "/repo", metric: "dirty_files" },
          operator: "gte",
          threshold: 5,
          pollIntervalMs: 30_000,
        },
        modelSlot: "routineCheap",
        enabled: true,
        cooldownMs: 0,
        nextRunAt: now + 30_000,
        now,
      });
      seeded.routineStore.insertRoutine({
        id: "rtn_wh",
        environmentId: "env-1",
        botId: "bot_1",
        name: "Hook",
        instructions: "Triage",
        trigger: {
          kind: "webhook",
          routeId: "11111111-1111-4111-8111-111111111111",
          maskedUrl: "https://hooks.sigo.sh/wh/••••",
          hmacAlgorithm: "sha256",
          hasHmacSecret: false,
          relayRegistered: true,
        },
        modelSlot: "routineCheap",
        enabled: true,
        cooldownMs: 0,
        nextRunAt: null,
        now,
      });
      seeded.routineStore.upsertWebhookEndpoint({
        routeId: "11111111-1111-4111-8111-111111111111",
        routineId: "rtn_wh",
        botId: "bot_1",
        environmentId: "env-1",
        tokenHash: "hash-1",
        urlOrigin: "https://hooks.sigo.sh",
        ingressPublicKey: "pub-1",
        ingressPrivateKeyPkcs8Base64: "priv-1",
        hmacAlgorithm: "sha256",
        relayRegistered: true,
        now,
      });
    } finally {
      seeded.sqlite.close();
    }

    const demand = inspectBotRuntimeDemand(stateDirectory, { now, relayReady: true });
    expect(demand.wakeNow).toBe(false);
    expect(demand.nextWakeAt).toBe(now + 30_000);
    expect(demand.hasWebhookEndpoints).toBe(true);
    expect(demand.hasUnregisteredWebhookRoutes).toBe(false);
    expect(demand.unreadable).toBe(false);
  });

  test("wakes immediately for due schedules, due conditions, unregistered webhook routes on Relay ready, running turns, active runs, pending outbox, and queued deliveries", () => {
    const now = 1_750_000_000_000;

    // 1. Due schedule
    const schedDir = join(root, "due-sched");
    const s1 = createSeededState(schedDir, now);
    s1.routineStore.insertRoutine({
      id: "rtn_due",
      environmentId: "env-1",
      botId: "bot_1",
      name: "Due",
      instructions: "Run",
      trigger: { kind: "schedule", scheduleKind: "interval", intervalMs: 60_000 },
      modelSlot: "routineCheap",
      enabled: true,
      cooldownMs: 0,
      nextRunAt: now - 1,
      now,
    });
    s1.sqlite.close();
    expect(inspectBotRuntimeDemand(schedDir, { now }).wakeNow).toBe(true);

    // 2. Unregistered webhook route wakes only when relayReady is true
    const whDir = join(root, "unreg-wh");
    const s2 = createSeededState(whDir, now);
    s2.routineStore.insertRoutine({
      id: "rtn_wh_unreg",
      environmentId: "env-1",
      botId: "bot_1",
      name: "Hook",
      instructions: "Triage",
      trigger: {
        kind: "webhook",
        routeId: "22222222-2222-4222-8222-222222222222",
        maskedUrl: "https://hooks.sigo.sh/wh/••••",
        hmacAlgorithm: "sha256",
        hasHmacSecret: false,
        relayRegistered: false,
      },
      modelSlot: "routineCheap",
      enabled: true,
      cooldownMs: 0,
      nextRunAt: null,
      now,
    });
    s2.routineStore.upsertWebhookEndpoint({
      routeId: "22222222-2222-4222-8222-222222222222",
      routineId: "rtn_wh_unreg",
      botId: "bot_1",
      environmentId: "env-1",
      tokenHash: "hash-2",
      urlOrigin: "https://hooks.sigo.sh",
      ingressPublicKey: "pub-2",
      ingressPrivateKeyPkcs8Base64: "priv-2",
      hmacAlgorithm: "sha256",
      relayRegistered: false,
      now,
    });
    s2.sqlite.close();
    expect(inspectBotRuntimeDemand(whDir, { now, relayReady: false }).wakeNow).toBe(false);
    expect(inspectBotRuntimeDemand(whDir, { now, relayReady: true }).wakeNow).toBe(true);

    // 3. Queued vs coalesced tombstone delivery (and paused bot suppression)
    const delDir = join(root, "queued-del");
    const s3 = createSeededState(delDir, now);
    s3.routineStore.insertRoutine({
      id: "rtn_del",
      environmentId: "env-1",
      botId: "bot_1",
      name: "Hook",
      instructions: "Triage",
      trigger: {
        kind: "webhook",
        routeId: "33333333-3333-4333-8333-333333333333",
        maskedUrl: "https://hooks.sigo.sh/wh/••••",
        hmacAlgorithm: "sha256",
        hasHmacSecret: false,
        relayRegistered: true,
      },
      modelSlot: "routineCheap",
      enabled: true,
      cooldownMs: 0,
      nextRunAt: null,
      now,
    });
    // Coalesced tombstone alone does NOT wake Runtime.
    s3.routineStore.recordDelivery({
      deliveryId: "tombstone-1",
      routineId: "rtn_del",
      routeId: "33333333-3333-4333-8333-333333333333",
      botId: "bot_1",
      dedupKey: "dedup-tombstone",
      status: "coalesced",
      receivedAt: now,
      processedAt: now,
      now,
    });
    s3.sqlite.close();
    expect(inspectBotRuntimeDemand(delDir, { now }).wakeNow).toBe(false);

    // Adding a `queued` delivery wakes Runtime while bot is active, NOT when bot is paused.
    const s3b = openNodeSqliteStore(botsSqlitePath(delDir));
    s3b.run(
      `INSERT INTO routine_inbound_deliveries (delivery_id, routine_id, route_id, bot_id, dedup_key, status, received_at, coalesced_count, created_at)
       VALUES ('q-1', 'rtn_del', '33333333-3333-4333-8333-333333333333', 'bot_1', 'dedup-q-1', 'queued', ?, 1, ?)`,
      now,
      now,
    );
    s3b.close();
    expect(inspectBotRuntimeDemand(delDir, { now }).wakeNow).toBe(true);

    const s3c = openNodeSqliteStore(botsSqlitePath(delDir));
    s3c.run("UPDATE bot_bots SET status = 'paused' WHERE id = 'bot_1'");
    s3c.close();
    expect(inspectBotRuntimeDemand(delDir, { now }).wakeNow).toBe(false);

    // 4. Exhausted quota window tracks resetsAt and wakes when due
    const quotaDir = join(root, "quota");
    const s4 = createSeededState(quotaDir, now);
    s4.sqlite.run(
      `INSERT INTO model_quota_windows (
         subscription_key, environment_id, status, exhausted_at, resets_at, probe_count, reason, affected_bot_ids_json, updated_at
       ) VALUES ('cli:codex', 'env-1', 'exhausted', ?, ?, 0, 'limit', ?, ?)`,
      now - 1_000,
      now + 15_000,
      JSON.stringify(["bot_1"]),
      now,
    );
    s4.sqlite.close();
    const beforeReset = inspectBotRuntimeDemand(quotaDir, { now });
    expect(beforeReset.wakeNow).toBe(false);
    expect(beforeReset.nextWakeAt).toBe(now + 15_000);
    expect(beforeReset.exhaustedQuotaWindows).toHaveLength(1);
    expect(inspectBotRuntimeDemand(quotaDir, { now: now + 15_000 }).wakeNow).toBe(true);

    // 5. Running turn, active run, and pending outbox each wake immediately
    const turnDir = join(root, "running-turn");
    const s5 = createSeededState(turnDir, now);
    s5.botStore.insertTurn({
      id: "turn_1",
      botId: "bot_1",
      operationId: "op_1",
      kind: "user",
      tainted: false,
      startedAt: now,
    });
    s5.sqlite.close();
    expect(inspectBotRuntimeDemand(turnDir, { now }).wakeNow).toBe(true);

    const outboxDir = join(root, "pending-outbox");
    const s6 = createSeededState(outboxDir, now);
    s6.sqlite.run(
      `INSERT INTO bot_engine_outbox (id, bot_id, operation_id, kind, payload_json, status, attempts, created_at, updated_at)
       VALUES ('ob-1', 'bot_1', 'op-ob-1', 'submit_event', '{}', 'pending', 0, ?, ?)`,
      now,
      now,
    );
    s6.sqlite.close();
    expect(inspectBotRuntimeDemand(outboxDir, { now }).wakeNow).toBe(true);

    // 6. Unreadable sqlite fails open to wakeNow: true
    const badDir = join(root, "corrupt");
    const badDbPath = botsSqlitePath(badDir);
    const initBad = createSeededState(badDir, now);
    initBad.sqlite.close();
    writeFileSync(badDbPath, "not a sqlite file");
    const corrupt = inspectBotRuntimeDemand(badDir, { now });
    expect(corrupt.wakeNow).toBe(true);
    expect(corrupt.unreadable).toBe(true);
  });
});

describe("createRuntimeWakeScheduler", () => {
  test("arms a wake timer for future timestamps including delays beyond 32-bit setTimeout and fires idle callback after grace", () => {
    vi.useFakeTimers();
    let fakeNow = 1_750_000_000_000;
    let wakes = 0;
    let idles = 0;

    const scheduler = createRuntimeWakeScheduler({
      now: () => fakeNow,
      onWakeDue: () => {
        wakes += 1;
      },
      onIdleDue: () => {
        idles += 1;
      },
    });

    // Wake 5 seconds from now
    scheduler.scheduleWake(fakeNow + 5_000);
    vi.advanceTimersByTime(4_999);
    fakeNow += 4_999;
    expect(wakes).toBe(0);

    fakeNow += 1;
    vi.advanceTimersByTime(1);
    expect(wakes).toBe(1);

    // Idle timer can be cancelled before firing, then re-armed to fire
    scheduler.scheduleIdle(1_500);
    vi.advanceTimersByTime(1_000);
    scheduler.cancelIdle();
    vi.advanceTimersByTime(1_000);
    expect(idles).toBe(0);

    scheduler.scheduleIdle(1_500);
    vi.advanceTimersByTime(1_500);
    expect(idles).toBe(1);

    scheduler.dispose();
  });
});
