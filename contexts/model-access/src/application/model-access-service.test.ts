import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { openNodeSqliteStore, runNamespaceMigrations } from "@sigo/sqlite-store";
import { afterEach, describe, expect, it } from "vitest";

import type { ConsolidatedWakeBatch, QuotaWindowState } from "../contract.ts";
import { BOTS_TABLE_STUB } from "../infrastructure/bots-table-stub.test-support.ts";
import { MODEL_ACCESS_MIGRATIONS } from "../infrastructure/migrations.ts";
import { createModelAccessService } from "./model-access-service.ts";

describe("ModelAccessService & QuotaWindowState anti-storm coalescing", () => {
  const dirs: string[] = [];

  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("shares environment-scoped QuotaWindowState across Bots, arms one wake timer, and coalesces storms into one consolidated batch per target", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sigo-model-service-"));
    dirs.push(dir);
    const sqlite = openNodeSqliteStore(join(dir, "bots.sqlite"), { privateDir: true });
    runNamespaceMigrations(sqlite, [BOTS_TABLE_STUB, MODEL_ACCESS_MIGRATIONS]);

    let now = 1_700_000_000_000;
    const armedTimers: Array<{ delayMs: number; callback: () => void; cleared: boolean }> = [];
    const exhaustedEvents: QuotaWindowState[] = [];
    const resumedBatches: ConsolidatedWakeBatch[] = [];

    const service = createModelAccessService({
      sqlite,
      environmentId: "env-1",
      stateDirectory: dir,
      loginShell: { run: async () => undefined },
      now: () => now,
      timerScheduler: {
        setTimeout(cb, delayMs) {
          const entry = { delayMs, callback: cb, cleared: false };
          armedTimers.push(entry);
          return entry;
        },
        clearTimeout(handle) {
          const entry = handle as { cleared: boolean };
          entry.cleared = true;
        },
      },
      onQuotaExhausted: (window) => {
        exhaustedEvents.push(window);
      },
      onQuotaResume: async (batches) => {
        resumedBatches.push(...batches);
      },
    });

    try {
      const resetsAt = now + 60_000;

      // Bot A hits quota exhaustion on claude-code subscription.
      const w1 = service.reportQuotaExhausted({
        subscriptionKey: "cli:claude-code",
        resetsAt,
        reason: "5-hour usage limit reached",
        affectedBotIds: ["bot_alpha"],
      });
      expect(w1.status).toBe("exhausted");
      expect(w1.resetsAt).toBe(resetsAt);
      expect(w1.affectedBotIds).toEqual(["bot_alpha"]);
      expect(armedTimers.filter((t) => !t.cleared)).toHaveLength(1);
      expect(service.getNextWakeAt()).toBe(resetsAt);

      // Bot B on the same environment using the same subscription shares the exact same window & single timer.
      const w2 = service.reportQuotaExhausted({
        subscriptionKey: "cli:claude-code",
        resetsAt,
        reason: "5-hour usage limit reached",
        affectedBotIds: ["bot_beta"],
      });
      expect(w2.affectedBotIds).toEqual(["bot_alpha", "bot_beta"]);
      expect(armedTimers.filter((t) => !t.cleared)).toHaveLength(1);
      expect(exhaustedEvents).toHaveLength(2);

      // Enqueue a storm of 5 repeated webhook events for the same (source, entityKey) on bot_alpha task #41,
      // plus 2 events for a different entityKey on bot_alpha task #41, plus 3 routine events on bot_beta.
      for (let i = 1; i <= 5; i += 1) {
        now += 1_000;
        service.enqueueQuotaEvent({
          subscriptionKey: "cli:claude-code",
          botId: "bot_alpha",
          taskId: "task_41",
          source: "github_webhook",
          entityKey: "pr#41",
          payload: { seq: i, status: i === 5 ? "green" : "pending" },
        });
      }
      service.enqueueQuotaEvent({
        subscriptionKey: "cli:claude-code",
        botId: "bot_alpha",
        taskId: "task_41",
        source: "ci_check",
        entityKey: "check:lint",
        payload: { conclusion: "success" },
      });
      for (let i = 1; i <= 3; i += 1) {
        service.enqueueQuotaEvent({
          subscriptionKey: "cli:claude-code",
          botId: "bot_beta",
          routineId: "routine_sentry",
          source: "sentry_webhook",
          entityKey: "issue:SENTRY-99",
          payload: { occurrences: i * 10 },
        });
      }

      const quotaSnap = service.getQuotaSnapshot();
      expect(quotaSnap.queuedEvents).toHaveLength(3); // 3 unique (target, source, entityKey) rows, not 9!
      expect(quotaSnap.windows[0]?.queuedCount).toBe(9);

      // Advance clock to resetsAt and fire the single wake timer.
      now = resetsAt + 1;
      const activeTimer = armedTimers.find((t) => !t.cleared);
      expect(activeTimer).toBeDefined();
      activeTimer!.callback();
      await service.waitForPendingWake();

      // Should have emitted exactly 2 consolidated batches: one for (bot_alpha, task_41) and one for (bot_beta, routine_sentry).
      expect(resumedBatches).toHaveLength(2);
      const alphaBatch = resumedBatches.find((b) => b.botId === "bot_alpha");
      const betaBatch = resumedBatches.find((b) => b.botId === "bot_beta");

      expect(alphaBatch?.taskId).toBe("task_41");
      expect(alphaBatch?.totalEventCount).toBe(6);
      expect(alphaBatch?.events).toHaveLength(2);
      const prEvent = alphaBatch?.events.find((e) => e.entityKey === "pr#41");
      expect(prEvent?.eventCount).toBe(5);
      expect(prEvent?.latestPayload).toEqual({ seq: 5, status: "green" });

      expect(betaBatch?.routineId).toBe("routine_sentry");
      expect(betaBatch?.totalEventCount).toBe(3);
      expect(betaBatch?.events).toHaveLength(1);
      expect(betaBatch?.events[0]?.latestPayload).toEqual({ occurrences: 30 });

      // Window is back to ok and queue is drained.
      expect(service.getQuotaSnapshot().windows[0]?.status).toBe("ok");
      expect(service.getQuotaSnapshot().queuedEvents).toHaveLength(0);
      expect(service.getNextWakeAt()).toBeUndefined();
    } finally {
      service.close();
      sqlite.close();
    }
  });

  it("uses bounded exponential probe backoff when resetsAt is not machine-readable", () => {
    const dir = mkdtempSync(join(tmpdir(), "sigo-model-backoff-"));
    dirs.push(dir);
    const sqlite = openNodeSqliteStore(join(dir, "bots.sqlite"), { privateDir: true });
    runNamespaceMigrations(sqlite, [BOTS_TABLE_STUB, MODEL_ACCESS_MIGRATIONS]);

    const now = 1_700_000_000_000;
    const service = createModelAccessService({
      sqlite,
      environmentId: "env-2",
      stateDirectory: dir,
      loginShell: { run: async () => undefined },
      now: () => now,
      timerScheduler: {
        setTimeout: () => ({}),
        clearTimeout: () => undefined,
      },
    });

    try {
      const first = service.reportQuotaExhausted({
        subscriptionKey: "cli:codex",
        reason: "Usage cap reached",
        affectedBotIds: ["bot_1"],
      });
      expect(first.resetsAt).toBe(now + 60_000);
      expect(first.probeCount).toBe(1);

      const second = service.reportQuotaExhausted({
        subscriptionKey: "cli:codex",
        reason: "Still exhausted",
        affectedBotIds: ["bot_1"],
      });
      expect(second.resetsAt).toBe(now + 120_000);
      expect(second.probeCount).toBe(2);
    } finally {
      service.close();
      sqlite.close();
    }
  });

  it("validates custom HTTPS credentials with SSRF + tool-call probe and updates slots cleanly", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sigo-model-cred-"));
    dirs.push(dir);
    const sqlite = openNodeSqliteStore(join(dir, "bots.sqlite"), { privateDir: true });
    runNamespaceMigrations(sqlite, [BOTS_TABLE_STUB, MODEL_ACCESS_MIGRATIONS]);

    const service = createModelAccessService({
      sqlite,
      environmentId: "env-3",
      stateDirectory: dir,
      loginShell: { run: async () => undefined },
      lookupHost: async () => [{ address: "93.184.216.34", family: 4 }],
      fetchFn: async () =>
        Response.json({
          choices: [
            {
              message: {
                role: "assistant",
                tool_calls: [
                  {
                    id: "call_1",
                    type: "function",
                    function: { name: "sigo_probe_echo", arguments: '{"ping":"ok"}' },
                  },
                ],
              },
            },
          ],
        }),
    });

    try {
      // Rejects HTTP custom endpoint.
      await expect(
        service.upsertCredential({
          label: "Bad HTTP",
          provider: "custom",
          mode: "custom_https",
          apiKey: "sk-1234567890",
          baseUrl: "http://api.example.com/v1",
          modelId: "m1",
        }),
      ).rejects.toMatchObject({ error: { kind: "endpoint_rejected" } });

      // Accepts compliant HTTPS custom endpoint.
      const saved = await service.upsertCredential({
        label: "Custom Gateway",
        provider: "custom",
        mode: "custom_https",
        apiKey: "sk-custom-secret-9999",
        baseUrl: "https://gateway.example.com/v1",
        modelId: "my-tool-model",
      });
      expect(saved.keyHint).toBe("sk-c...9999");
      expect(saved.verifiedAt).not.toBeNull();

      // A Bot's Routines follow its Bot model unless set on their own.
      const endpoint = {
        mode: "custom_https",
        provider: "custom",
        modelId: "my-tool-model",
        credentialId: saved.id,
      } as const;
      const { slots, readiness } = service.updateSlots({ botId: "bot-1", brain: endpoint });
      expect(slots.routineCheap).toEqual(endpoint);
      expect(readiness).toMatchObject({ state: "ready", credentialId: saved.id });
      const resolved = service.resolveBotModel({
        botId: "bot-1",
        slot: "routineCheap",
        registeredProviders: new Set([`cred:${saved.id}`]),
      });
      expect(resolved).toEqual({
        ok: true,
        model: { provider: `cred:${saved.id}`, modelId: "my-tool-model" },
      });

      // Another Bot has no model of its own: no environment default stands in (ADR-0057).
      expect(
        service.resolveBotModel({
          botId: "bot-2",
          slot: "brain",
          registeredProviders: new Set([`cred:${saved.id}`]),
        }),
      ).toMatchObject({ ok: false, error: { error: { kind: "no_model" } } });
      expect(() => service.updateSlots({ botId: "bot-2", routineCheap: endpoint })).toThrow(
        /Choose a Bot model/,
      );

      // A provider rejecting the key shows as a rejected credential until it is saved again.
      service.markCredentialRejected(saved.id);
      expect(service.botModelReadiness("bot-1")).toMatchObject({
        state: "credential_rejected",
        fix: { kind: "replace_key", credentialId: saved.id },
      });
    } finally {
      service.close();
      sqlite.close();
    }
  });

  it("a Create menu refresh of host runtime discovery is what Bot settings read next", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sigo-model-runtimes-"));
    dirs.push(dir);
    const sqlite = openNodeSqliteStore(join(dir, "bots.sqlite"), { privateDir: true });
    runNamespaceMigrations(sqlite, [BOTS_TABLE_STUB, MODEL_ACCESS_MIGRATIONS]);
    const service = createModelAccessService({
      sqlite,
      environmentId: "env-4",
      stateDirectory: dir,
      loginShell: {
        run: async () =>
          [
            "sigo-host-runtime:codex\t/opt/bin/codex\tready\tcodex-cli 1.0",
            "sigo-host-runtime:opencode\t/opt/bin/opencode\tready\t0.9",
          ].join("\n"),
      },
    });

    try {
      const runtimes = await service.refreshHostRuntimes();

      expect(runtimes?.find((runtime) => runtime.id === "opencode")).toEqual({
        id: "opencode",
        status: "ready",
        executablePath: "/opt/bin/opencode",
      });
      expect(
        service.getOverview().detectedClis.find((agent) => agent.id === "codex"),
      ).toMatchObject({ status: "ready", executablePath: "/opt/bin/codex" });
    } finally {
      service.close();
      sqlite.close();
    }
  });
  it("a fresh refresh does not reuse a probe that read the agent before the caller's change", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sigo-model-fresh-"));
    dirs.push(dir);
    const sqlite = openNodeSqliteStore(join(dir, "bots.sqlite"), { privateDir: true });
    runNamespaceMigrations(sqlite, [BOTS_TABLE_STUB, MODEL_ACCESS_MIGRATIONS]);
    let status = "sign_in_required";
    const pending: Array<() => void> = [];
    const service = createModelAccessService({
      sqlite,
      environmentId: "env-5",
      stateDirectory: dir,
      loginShell: {
        run(): Promise<string> {
          // The probe reads the login status when it starts, then waits like a slow login shell.
          const line = `sigo-host-runtime:codex\t/opt/bin/codex\t${status}\tcodex-cli 1.0`;
          return new Promise((resolve) => pending.push(() => resolve(line)));
        },
      },
    });

    try {
      const stale = service.refreshHostRuntimes();
      status = "ready";
      const fresh = service.refreshHostRuntimes({ fresh: true });
      pending.shift()?.();
      expect((await stale)?.find(({ id }) => id === "codex")?.status).toBe("sign_in_required");
      await expect.poll(() => pending.length).toBe(1);
      pending.shift()?.();
      expect((await fresh)?.find(({ id }) => id === "codex")?.status).toBe("ready");
    } finally {
      service.close();
      sqlite.close();
    }
  });
});
