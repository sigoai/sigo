import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { BOT_MIGRATIONS, createBotFileStore, createBotStore } from "@sigo/bots/server";
import { ROUTINE_MIGRATIONS, createRoutineStore, createRoutineVault } from "@sigo/routines/server";
import { openNodeSqliteStore, runNamespaceMigrations } from "@sigo/sqlite-store";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { z } from "zod";

import { botsSqlitePath } from "../src/bot-state.ts";
import { readJson, reject, send } from "../src/http-io.ts";
import { createRuntimeSupervisor } from "../src/runtime-supervisor.ts";
import {
  runtimeActivateInputSchema,
  runtimeDrainInputSchema,
  runtimeQuotaInputSchema,
  runtimeRelayFrameSchema,
} from "../src/runtime-worker-contract.ts";
import { handleRuntimeDrainRequest } from "../src/runtime-worker-drain.ts";
import type { WorkerProcess, WorkerStartOptions } from "../src/worker-process.ts";
import { listenPrivateWorkerSocket, WORKER_PROTOCOL } from "../src/worker-transport.ts";

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "sigo-rt-sup-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

interface MockRuntimeWorker {
  readonly pid: number;
  readonly executable: string;
  readonly signal: AbortSignal;
  readonly activations: Array<{ resetConditionBaselines?: boolean | undefined }>;
  readonly relayFrames: string[];
  readonly quotaReports: Array<{ subscriptionKey: string; resetsAt: number | null }>;
  relayReadyCount: number;
  accepting: boolean;
  busy: boolean;
  nextWakeAt: number | null;
  exhausted: Array<{
    subscriptionKey: string;
    exhaustedAt?: number;
    resetsAt: number | null;
    probeCount: number;
  }>;
  quiesceDelayMs: number;
  drainRequests: number[];
  drainReply?: {
    drained: boolean;
    timedOut: boolean;
    interruptedTurns: number;
    uncertainActionCount: number;
  };
  onIdleCheck?: () => Promise<"normal" | "busy" | "drop_after_refuse">;
  emitState(): void;
  crash(reason?: string): void;
}

function createWorkerHarness(options?: {
  readonly onActivated?: (worker: MockRuntimeWorker) => void;
}) {
  const workers: MockRuntimeWorker[] = [];
  let nextPid = 90_000;

  const spawnWorker = async (start: WorkerStartOptions): Promise<WorkerProcess> => {
    const pid = nextPid++;
    const socketDir = mkdtempSync(join(root, "sock-"));
    const socketPath = join(socketDir, "worker.sock");
    const lifetime = new AbortController();
    let resolveExit!: (reason: string) => void;
    const exited = new Promise<string>((resolve) => {
      resolveExit = resolve;
    });

    const record: MockRuntimeWorker = {
      pid,
      executable: start.executable,
      signal: lifetime.signal,
      activations: [],
      relayFrames: [],
      quotaReports: [],
      relayReadyCount: 0,
      accepting: false,
      busy: false,
      nextWakeAt: null,
      exhausted: [],
      quiesceDelayMs: 0,
      drainRequests: [],
      emitState() {
        start.onMessage({
          type: "state",
          busy: record.busy,
          nextWakeAt: record.nextWakeAt,
          exhausted: record.exhausted,
        });
      },
      crash(reason = "SIGKILL") {
        if (lifetime.signal.aborted) return;
        lifetime.abort();
        server.close();
        server.closeAllConnections();
        resolveExit(reason);
      },
    };

    const server = await listenPrivateWorkerSocket(socketPath, (req, res) => {
      void (async () => {
        if (req.url === "/drain") {
          const body = runtimeDrainInputSchema.parse(await readJson(req));
          record.drainRequests.push(body.timeoutMs);
          record.accepting = false;
          return send(
            res,
            200,
            record.drainReply ?? {
              drained: true,
              timedOut: false,
              interruptedTurns: 0,
              uncertainActionCount: 0,
            },
          );
        }
        if (req.url === "/idle-check") {
          const mode = (await record.onIdleCheck?.()) ?? "normal";
          if (mode === "drop_after_refuse") {
            record.accepting = false;
            res.destroy();
            return;
          }
          if (mode === "busy" || record.busy) {
            return send(res, 200, { idle: false, nextWakeAt: record.nextWakeAt });
          }
          record.accepting = false;
          return send(res, 200, { idle: true, nextWakeAt: record.nextWakeAt });
        }
        if (!record.accepting) {
          return reject(res, 503, "runtime_unavailable");
        }
        if (req.url === "/publish-snapshots") {
          return send(res, 200, { published: true, presenceSeq: 1, botsPublished: 1 });
        }
        if (req.url === "/relay-ready") {
          record.relayReadyCount += 1;
          return send(res, 200, {});
        }
        if (req.url === "/relay-frame") {
          const body = runtimeRelayFrameSchema.parse(await readJson(req));
          record.relayFrames.push(body.frame);
          return send(res, 200, {});
        }
        if (req.url === "/quota") {
          const body = runtimeQuotaInputSchema.parse(await readJson(req));
          record.quotaReports.push(body);
          record.exhausted = [
            {
              subscriptionKey: body.subscriptionKey,
              exhaustedAt: Date.now(),
              resetsAt: body.resetsAt,
              probeCount: 0,
            },
          ];
          if (body.resetsAt !== null) record.nextWakeAt = body.resetsAt;
          record.emitState();
          return send(res, 200, {});
        }
        if (req.url === "/tick") {
          return send(res, 200, {});
        }
        return send(res, 200, {});
      })();
    });

    workers.push(record);

    return {
      pid,
      path: socketPath,
      executable: start.executable,
      exited,
      signal: lifetime.signal,
      health: { protocol: WORKER_PROTOCOL, role: "runtime", storage: "v1" },
      async activate(body) {
        const parsed = runtimeActivateInputSchema.parse(body ?? {});
        record.activations.push(parsed);
        record.accepting = true;
        options?.onActivated?.(record);
        record.emitState();
      },
      async quiesce() {
        if (record.quiesceDelayMs > 0) {
          await new Promise((r) => setTimeout(r, record.quiesceDelayMs));
        }
      },
      async stop() {
        if (!lifetime.signal.aborted) {
          lifetime.abort();
          server.close();
          server.closeAllConnections();
          resolveExit("SIGTERM");
        }
        await exited;
      },
    };
  };

  return { workers, spawnWorker };
}

function seedState(
  stateDirectory: string,
  fn: (ctx: {
    sqlite: ReturnType<typeof openNodeSqliteStore>;
    botStore: ReturnType<typeof createBotStore>;
    routineStore: ReturnType<typeof createRoutineStore>;
    now: number;
  }) => void,
) {
  const now = Date.now();
  const sqlite = openNodeSqliteStore(botsSqlitePath(stateDirectory), { privateDir: true });
  runNamespaceMigrations(sqlite, [BOT_MIGRATIONS, ROUTINE_MIGRATIONS]);
  const botStore = createBotStore(sqlite, createBotFileStore(join(stateDirectory, "bots")));
  const routineStore = createRoutineStore({
    sqlite,
    vault: createRoutineVault(randomBytes(32)),
    environmentId: "env-1",
  });
  botStore.insertBot({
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
  try {
    fn({ sqlite, botStore, routineStore, now });
  } finally {
    sqlite.close();
  }
}

describe("RuntimeSupervisor on-demand wake and idle exit", () => {
  test("stays stopped at boot for idle Bots/Routines, wakes on demand with baseline preservation, buffers webhooks during idle exit, and returns to idle", async () => {
    const stateDirectory = join(root, "state-1");
    const futureWake = Date.now() + 60_000;
    seedState(stateDirectory, ({ routineStore, now }) => {
      routineStore.insertRoutine({
        id: "rtn_future",
        environmentId: "env-1",
        botId: "bot_1",
        name: "Future routine",
        instructions: "Run later",
        trigger: { kind: "schedule", scheduleKind: "interval", intervalMs: 60_000 },
        modelSlot: "routineCheap",
        enabled: true,
        cooldownMs: 0,
        nextRunAt: futureWake,
        now,
      });
    });

    const logs: string[] = [];
    const harness = createWorkerHarness({
      onActivated(worker) {
        worker.nextWakeAt = futureWake;
      },
    });
    const supervisor = createRuntimeSupervisor(
      {
        executable: "/bin/sigo-v1",
        idleTimeoutMs: 80,
        spawnWorker: harness.spawnWorker,
      },
      { stateDirectory, environmentId: "env-1" },
      (msg) => logs.push(msg),
    );

    try {
      await supervisor.start();
      // Configured idle Bot + future Routine do NOT start Runtime at boot, while nextWakeAt stays accurate.
      expect(harness.workers).toHaveLength(0);
      expect(supervisor.nextWakeAt()).toBe(futureWake);

      // Relay ready without webhook endpoints does NOT wake Runtime.
      supervisor.onRelayReady(() => undefined);
      await new Promise((r) => setTimeout(r, 40));
      expect(harness.workers).toHaveLength(0);

      // 1. User request wakes Runtime; first activation resets cold-boot condition baselines.
      const snap = await supervisor.publishSnapshots();
      expect(snap.published).toBe(true);
      expect(harness.workers).toHaveLength(1);
      expect(harness.workers[0]?.activations).toEqual([{ resetConditionBaselines: true }]);

      // Wait for idle grace -> Runtime exits cleanly!
      await expect
        .poll(() => logs.some((l) => l.includes("Runtime worker idle; stopped")))
        .toBe(true);

      // 2. Incoming Relay webhook wakes Runtime, preserves condition baselines (false!), delivers frame, then idles out.
      supervisor.onRelayFrame('webhook:deliver {"deliveryId":"d1"}');
      await expect
        .poll(() => harness.workers[1]?.relayFrames)
        .toEqual(['webhook:deliver {"deliveryId":"d1"}']);
      expect(harness.workers[1]?.activations).toEqual([{ resetConditionBaselines: false }]);

      // 3. Work arriving DURING idle quiesce/stop re-wakes Runtime and executes without loss.
      const w2 = harness.workers[1]!;
      w2.quiesceDelayMs = 150;
      // Wait until idle grace fires and w2 starts quiescing, then send a webhook frame mid-shutdown.
      await new Promise((r) => setTimeout(r, 110));
      supervisor.onRelayFrame('webhook:deliver {"deliveryId":"during-shutdown"}');
      await expect.poll(() => harness.workers.length).toBeGreaterThanOrEqual(3);
      await expect
        .poll(() => harness.workers[2]?.relayFrames)
        .toEqual(['webhook:deliver {"deliveryId":"during-shutdown"}']);
    } finally {
      await supervisor.stop();
    }
  });

  test("wakes on scheduled timer and restarts after crash only when work is pending", async () => {
    const stateDirectory = join(root, "state-2");
    const dueSoon = Date.now() + 120;
    seedState(stateDirectory, ({ routineStore, now }) => {
      routineStore.insertRoutine({
        id: "rtn_soon",
        environmentId: "env-1",
        botId: "bot_1",
        name: "Soon routine",
        instructions: "Run soon",
        trigger: { kind: "schedule", scheduleKind: "interval", intervalMs: 60_000 },
        modelSlot: "routineCheap",
        enabled: true,
        cooldownMs: 0,
        nextRunAt: dueSoon,
        now,
      });
    });

    const logs: string[] = [];
    const harness = createWorkerHarness({
      onActivated(worker) {
        // Simulate scheduler advancing next_run_at on wake so it can return to idle.
        const sqlite = openNodeSqliteStore(botsSqlitePath(stateDirectory));
        sqlite.run(
          "UPDATE routine_routines SET next_run_at = ? WHERE id = 'rtn_soon'",
          Date.now() + 60_000,
        );
        sqlite.close();
        worker.nextWakeAt = Date.now() + 60_000;
      },
    });

    const supervisor = createRuntimeSupervisor(
      {
        executable: "/bin/sigo-v1",
        idleTimeoutMs: 80,
        spawnWorker: harness.spawnWorker,
      },
      { stateDirectory, environmentId: "env-1" },
      (msg) => logs.push(msg),
    );

    try {
      await supervisor.start();
      expect(harness.workers).toHaveLength(0);

      // 1. Supervisor wake timer fires when dueSoon arrives -> wakes Runtime automatically!
      await expect.poll(() => harness.workers.length, { timeout: 2_000 }).toBe(1);
      // Returns to idle exit after executing due work.
      await expect
        .poll(() => logs.filter((l) => l.includes("Runtime worker idle; stopped")).length)
        .toBe(1);

      // 2. Next demand spawns Runtime cleanly.
      await supervisor.publishSnapshots();
      const active = harness.workers[1]!;
      expect(active.executable).toBe("/bin/sigo-v1");
      expect(active.activations).toHaveLength(1);

      // 3. Crash while idle does NOT auto-restart; next request restarts cleanly.
      active.crash("SIGKILL");
      await new Promise((r) => setTimeout(r, 350));
      expect(harness.workers).toHaveLength(2);

      // 4. Crash while a Bot turn is running in SQLite DOES auto-restart for recovery!
      await supervisor.publishSnapshots();
      const running = harness.workers[2]!;
      const sqlite = openNodeSqliteStore(botsSqlitePath(stateDirectory));
      sqlite.run(
        `INSERT INTO bot_turns (id, bot_id, operation_id, kind, status, tainted, started_at)
         VALUES ('t-crash', 'bot_1', 'op-crash', 'user', 'running', 0, ?)`,
        Date.now(),
      );
      sqlite.close();
      running.crash("SIGKILL");
      await expect.poll(() => harness.workers.length, { timeout: 2_000 }).toBe(4);
    } finally {
      await supervisor.stop();
    }
  });

  test("fences concurrent demand across /idle-check (busy and idle) and tears down on /idle-check transport failure", async () => {
    const stateDirectory = join(root, "state-3");
    const logs: string[] = [];
    const harness = createWorkerHarness();

    const supervisor = createRuntimeSupervisor(
      {
        executable: "/bin/sigo-v1",
        idleTimeoutMs: 60,
        spawnWorker: harness.spawnWorker,
      },
      { stateDirectory, environmentId: "env-1" },
      (msg) => logs.push(msg),
    );

    try {
      await supervisor.start();

      // Wake worker 0 and hold its first /idle-check in flight returning busy (accepting stays true).
      await supervisor.publishSnapshots();
      const w0 = harness.workers[0]!;
      let idleCheckEntered!: () => void;
      const idleCheckInFlight = new Promise<void>((resolve) => {
        idleCheckEntered = resolve;
      });
      let releaseIdleCheck!: (mode: "normal" | "busy" | "drop_after_refuse") => void;
      const idleCheckGate = new Promise<"normal" | "busy" | "drop_after_refuse">((resolve) => {
        releaseIdleCheck = resolve;
      });
      w0.onIdleCheck = async () => {
        idleCheckEntered();
        return idleCheckGate;
      };

      await idleCheckInFlight;
      // Concurrent request arrives while /idle-check is in flight.
      const busyReq = supervisor.publishSnapshots();
      releaseIdleCheck("busy");
      expect((await busyReq).published).toBe(true);
      // Same worker handled the request without spawning a replacement or returning 503.
      expect(harness.workers).toHaveLength(1);

      // Next /idle-check on w0 confirms idle (sets accepting = false) while a concurrent request arrives.
      let idleCheck2Entered!: () => void;
      const idleCheck2InFlight = new Promise<void>((resolve) => {
        idleCheck2Entered = resolve;
      });
      let releaseIdleCheck2!: (mode: "normal" | "busy" | "drop_after_refuse") => void;
      const idleCheck2Gate = new Promise<"normal" | "busy" | "drop_after_refuse">((resolve) => {
        releaseIdleCheck2 = resolve;
      });
      w0.onIdleCheck = async () => {
        idleCheck2Entered();
        return idleCheck2Gate;
      };

      await idleCheck2InFlight;
      const idleExitReq = supervisor.publishSnapshots();
      releaseIdleCheck2("normal");
      expect((await idleExitReq).published).toBe(true);
      // w0 was stopped and w1 cleanly served the concurrent request with zero 503s.
      expect(w0.signal.aborted).toBe(true);
      expect(harness.workers).toHaveLength(2);

      // On w1, simulate /idle-check dropping the socket AFTER setting accepting = false.
      const w1 = harness.workers[1]!;
      let idleCheck3Entered!: () => void;
      const idleCheck3InFlight = new Promise<void>((resolve) => {
        idleCheck3Entered = resolve;
      });
      w1.onIdleCheck = async () => {
        idleCheck3Entered();
        return "drop_after_refuse";
      };

      await idleCheck3InFlight;
      // Wait for w1 teardown after transport failure; supervisor must NOT leave w1 wedged as active.
      await expect.poll(() => w1.signal.aborted, { timeout: 2_000 }).toBe(true);
      expect(logs.some((line) => line.includes("Runtime worker idle-check failed; stopped"))).toBe(
        true,
      );

      // Subsequent request spawns clean w2 and succeeds instead of wedging on 503.
      const recovered = await supervisor.publishSnapshots();
      expect(recovered.published).toBe(true);
      expect(harness.workers).toHaveLength(3);
    } finally {
      await supervisor.stop();
    }
  });

  test("reportQuota wakes an idle Runtime on demand and delivers the quota payload", async () => {
    const stateDirectory = join(root, "state-4");
    const harness = createWorkerHarness();

    const supervisor = createRuntimeSupervisor(
      {
        executable: "/bin/sigo-v1",
        idleTimeoutMs: 80,
        spawnWorker: harness.spawnWorker,
      },
      { stateDirectory, environmentId: "env-1" },
      () => undefined,
    );

    try {
      await supervisor.start();
      expect(harness.workers).toHaveLength(0);

      const resetsAt = Date.now() + 120_000;
      supervisor.reportQuota("cli:codex", resetsAt);

      await expect
        .poll(() => harness.workers[0]?.quotaReports, { timeout: 2_000 })
        .toEqual([{ subscriptionKey: "cli:codex", resetsAt }]);
      expect(supervisor.exhausted("cli:codex")?.resetsAt).toBe(resetsAt);
      expect(supervisor.nextWakeAt()).toBe(resetsAt);
    } finally {
      await supervisor.stop();
    }
  });

  test("drain returns immediately when idle and sends bounded /drain to an active Runtime before stopping", async () => {
    const stateDirectory = join(root, "state-drain");
    const logs: string[] = [];
    const harness = createWorkerHarness();

    const supervisor = createRuntimeSupervisor(
      {
        executable: "/bin/sigo-v1",
        idleTimeoutMs: 5_000,
        spawnWorker: harness.spawnWorker,
      },
      { stateDirectory, environmentId: "env-1" },
      (msg) => logs.push(msg),
    );

    try {
      await supervisor.start();
      // Idle Runtime: zero-cost immediate drain without spawning a worker.
      await expect(supervisor.drain(250)).resolves.toEqual({
        drained: true,
        timedOut: false,
        interruptedTurns: 0,
        uncertainActionCount: 0,
      });
      expect(harness.workers).toHaveLength(0);

      // Wake Runtime and simulate an active turn that hits the drain deadline.
      await supervisor.publishSnapshots();
      const active = harness.workers[0]!;
      active.drainReply = {
        drained: false,
        timedOut: true,
        interruptedTurns: 1,
        uncertainActionCount: 1,
      };
      const result = await supervisor.drain(300);
      expect(result).toEqual({
        drained: false,
        timedOut: true,
        interruptedTurns: 1,
        uncertainActionCount: 1,
      });
      expect(active.drainRequests).toEqual([300]);
      expect(active.signal.aborted).toBe(true);
    } finally {
      await supervisor.stop();
    }
  });

  test("handleRuntimeDrainRequest rejects malformed or schema-invalid payloads with 400 and allows empty body", async () => {
    const socketPath = join(root, "drain-handler.sock");
    let stopAcceptingCalls = 0;
    let lifecycle = Promise.resolve();
    const server = await listenPrivateWorkerSocket(socketPath, (req, res) => {
      lifecycle = handleRuntimeDrainRequest(req, res, lifecycle, {
        runtime: undefined,
        pending: new Set(),
        stopAccepting: () => {
          stopAcceptingCalls += 1;
        },
        stopScheduler: () => {},
        waitForLoops: async () => {},
      });
    });

    const postDrain = (body: string) =>
      new Promise<{ status: number; body: unknown }>((resolve, rejectRequest) => {
        const req = httpRequest(
          {
            socketPath,
            path: "/drain",
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "Content-Length": Buffer.byteLength(body),
            },
          },
          (res) => {
            const chunks: Buffer[] = [];
            res.on("data", (chunk: Buffer) => chunks.push(chunk));
            res.on("end", () => {
              resolve({
                status: res.statusCode ?? 0,
                body: JSON.parse(Buffer.concat(chunks).toString("utf8")),
              });
            });
          },
        );
        req.once("error", rejectRequest);
        req.end(body);
      });

    try {
      const errorSchema = z.object({ error: z.string() });
      const malformed = await postDrain("{not-json");
      expect(malformed.status).toBe(400);
      expect(errorSchema.parse(malformed.body)).toEqual({ error: "invalid_request" });

      const negativeTimeout = await postDrain(JSON.stringify({ timeoutMs: -1 }));
      expect(negativeTimeout.status).toBe(400);
      expect(errorSchema.parse(negativeTimeout.body)).toEqual({ error: "invalid_request" });

      const missingField = await postDrain(JSON.stringify({}));
      expect(missingField.status).toBe(400);
      expect(errorSchema.parse(missingField.body)).toEqual({ error: "invalid_request" });
      expect(stopAcceptingCalls).toBe(0);

      // Empty body defaults to DEFAULT_UPGRADE_DRAIN_MS and drains cleanly.
      const emptyBody = await postDrain("");
      expect(emptyBody.status).toBe(200);
      expect(emptyBody.body).toEqual({
        drained: true,
        timedOut: false,
        interruptedTurns: 0,
        uncertainActionCount: 0,
      });
      expect(stopAcceptingCalls).toBe(1);
    } finally {
      server.close();
      server.closeAllConnections();
    }
  });
});
