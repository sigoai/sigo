import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  BOT_MIGRATIONS,
  createBotFileStore,
  createBotService,
  createBotStore,
} from "@sigo/bots/server";
import { createDefaultBotResponder } from "@sigo/bots/testing";
import { createBrainProviderRegistry, createPiBrainAdapter } from "@sigo/pi-brain-adapter";
import { createFauxBrainProvider, registerFauxProvider } from "@sigo/pi-brain-adapter/testing";
import { openNodeSqliteStore, runNamespaceMigrations } from "@sigo/sqlite-store";
import { afterEach, describe, expect, test } from "vitest";

import { createBotPushSource } from "../src/bot-push-alerts.ts";

const cleanup: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const fn of cleanup.splice(0).toReversed()) {
    await fn();
  }
});

describe("createBotPushSource (SIGO-378)", () => {
  test("projects pending guardrail, question, delivery, and error cards and aggregates Live Activity counts", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sigo-bot-push-source-"));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));

    const sqlite = openNodeSqliteStore(join(dir, "bots.sqlite"), { privateDir: true });
    cleanup.push(() => sqlite.close());
    runNamespaceMigrations(sqlite, [BOT_MIGRATIONS]);

    const files = createBotFileStore(join(dir, "bots"));
    const store = createBotStore(sqlite, files);
    const provider = createFauxBrainProvider({
      tokensPerSecond: 1000,
      defaultResponder: createDefaultBotResponder(),
    });
    const registry = createBrainProviderRegistry();
    registerFauxProvider(registry, provider);
    const engine = await createPiBrainAdapter({
      engineDbPath: join(dir, "pi-engine.sqlite"),
      providerRegistry: registry,
      toolIdempotency: store.toolIdempotency,
      compactionMirror: store.compactionMirror,
      recoverySeed: store.recoverySeed,
    });
    cleanup.push(() => engine.close());

    const bots = createBotService({
      environmentId: "env-mac",
      environmentName: "MacBook Pro",
      store,
      files,
      engine,
      model: provider.modelRef,
      toolPackNames: [],
    });
    cleanup.push(() => bots.close());

    const created = await bots.createBot({
      name: "Iris",
      preset: "issue-to-pr",
      avatar: { seed: 1, tone: 1 },
    });
    const botId = created.bot.id;
    const t1 = await bots.createTask({ botId, title: "Add index to orders table" });
    const t2 = await bots.createTask({ botId, title: "Fix Safari payment button" });
    await bots.updateTask({
      botId,
      taskId: t2.task.id,
      action: "set_status",
      status: "in_progress",
    });

    const source = createBotPushSource(bots);
    let notified = 0;
    const unsub = source.subscribe(() => {
      notified += 1;
    });
    cleanup.push(unsub);

    bots.openDecisionCard({
      botId,
      kind: "guardrail",
      payload: {
        taskId: t1.task.id,
        taskNumber: t1.task.number,
        title: "Add index to orders table",
        ruleId: "prod_db",
        ruleLabel: "Production writes need your approval",
        actionCommand: 'psql "$PROD_DATABASE_URL" -f migration.sql',
      },
    });
    bots.openDecisionCard({
      botId,
      kind: "question",
      payload: {
        taskId: t1.task.id,
        taskNumber: t1.task.number,
        title: "Safari payment button",
        prompt: "Also fix Chrome?",
        options: [
          { key: "1", label: "Fix together" },
          { key: "2", label: "Ignore for now" },
        ],
      },
    });

    expect(notified).toBeGreaterThanOrEqual(2);
    const alerts = source.listAlerts();
    expect(alerts).toHaveLength(2);
    const guardrail = alerts.find((a) => a.category === "guardrail");
    const question = alerts.find((a) => a.category === "question");
    expect(guardrail?.options).toBeUndefined();
    expect(guardrail?.resolved).toBe(false);
    expect(question?.options).toEqual([
      { key: "1", label: "Fix together" },
      { key: "2", label: "Ignore for now" },
    ]);

    const live = source.liveActivity();
    expect(live.running).toBe(1);
    expect(live.waiting).toBe(1);
  });

  test("delivers routine hit pushes honoring Cooldown and suppresses all Bot alerts when notificationsMuted is enabled", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sigo-bot-push-mute-"));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));

    const sqlite = openNodeSqliteStore(join(dir, "bots.sqlite"), { privateDir: true });
    cleanup.push(() => sqlite.close());
    runNamespaceMigrations(sqlite, [BOT_MIGRATIONS]);

    const files = createBotFileStore(join(dir, "bots"));
    const store = createBotStore(sqlite, files);
    const provider = createFauxBrainProvider({
      tokensPerSecond: 1000,
      defaultResponder: createDefaultBotResponder(),
    });
    const registry = createBrainProviderRegistry();
    registerFauxProvider(registry, provider);
    const engine = await createPiBrainAdapter({
      engineDbPath: join(dir, "pi-engine.sqlite"),
      providerRegistry: registry,
      toolIdempotency: store.toolIdempotency,
      compactionMirror: store.compactionMirror,
      recoverySeed: store.recoverySeed,
    });
    cleanup.push(() => engine.close());

    const bots = createBotService({
      environmentId: "env-mac",
      environmentName: "MacBook Pro",
      store,
      files,
      engine,
      model: provider.modelRef,
      toolPackNames: [],
    });
    cleanup.push(() => bots.close());

    const created = await bots.createBot({
      name: "Nova",
      preset: "blank",
      avatar: { seed: 2, tone: 2 },
    });
    const botId = created.bot.id;

    let muted = false;
    let now = 1_700_000_000_000;
    const source = createBotPushSource(bots, {
      isBotMuted: (id) => id === botId && muted,
      now: () => now,
    });

    const routineSummary = {
      id: "rtn_1",
      environmentId: "env-mac",
      botId,
      name: "Hourly CI watch",
      instructions: "Check CI",
      trigger: {
        kind: "schedule" as const,
        scheduleKind: "interval" as const,
        intervalMs: 3_600_000,
      },
      modelSlot: "routineCheap" as const,
      enabled: true,
      version: 1,
      cooldownMs: 60_000,
      nextRunAt: now + 3_600_000,
      lastFiredAt: now,
      lastNotifiedAt: null,
      createdAt: now,
      updatedAt: now,
    };

    // First routine hit emits push alert; second within 60s cooldown is suppressed.
    expect(
      source.notifyRoutineHit({
        botId,
        routine: routineSummary,
        triggerSummary: "CI red on main",
        outputText: "Build failed on lint step",
        turnId: "turn_1",
      }),
    ).toBe(true);
    now += 10_000;
    expect(
      source.notifyRoutineHit({
        botId,
        routine: routineSummary,
        triggerSummary: "CI still red",
        outputText: "Still failing",
        turnId: "turn_2",
      }),
    ).toBe(false);

    // Advance past cooldown -> allowed.
    now += 60_000;
    expect(
      source.notifyRoutineHit({
        botId,
        routine: routineSummary,
        triggerSummary: "CI recovered",
        outputText: "All checks green",
        turnId: "turn_3",
      }),
    ).toBe(true);

    // Open a guardrail card too, then toggle mute -> all alerts become resolved (suppressed).
    bots.openDecisionCard({
      botId,
      kind: "guardrail",
      payload: {
        title: "Deploy prod",
        ruleId: "prod_deploy",
        ruleLabel: "Requires approval",
        actionCommand: "deploy --prod",
      },
    });
    expect(source.listAlerts().filter((a) => !a.resolved)).toHaveLength(3);

    muted = true;
    source.notifyMuteChanged();
    expect(source.listAlerts().filter((a) => !a.resolved)).toHaveLength(0);
    // Routine hit while muted returns false without enqueueing push.
    now += 120_000;
    expect(
      source.notifyRoutineHit({
        botId,
        routine: routineSummary,
        triggerSummary: "Muted hit",
        outputText: "Should not push",
        turnId: "turn_4",
      }),
    ).toBe(false);
  });
});
