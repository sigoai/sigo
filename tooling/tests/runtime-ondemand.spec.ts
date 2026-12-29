import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { cleanUp } from "./core-fixture.ts";
import { installScriptedCodingAgent } from "./fake-coding-agent.ts";
import { startLinkedEnvironment, type LinkedEnvironment } from "./linked-environment.ts";
import { localOwnerFetch, type LocalOwnerFetch } from "./local-environment.ts";
import { activeWorkerPids } from "./worker-upgrade-fixture.ts";

const routineDetailResponseSchema = z.object({
  routine: z.object({
    id: z.string(),
    nextRunAt: z.number().nullable(),
    lastFiredAt: z.number().nullable(),
    conditionState: z
      .object({
        state: z.string(),
        lastValue: z.number().nullable(),
        triggeredAt: z.number().nullable(),
      })
      .optional(),
  }),
  outputs: z.array(z.object({ id: z.string(), routineId: z.string() })),
});

function idleStopCount(output: string): number {
  return output.match(/Runtime worker idle; stopped/g)?.length ?? 0;
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function createTempGitRepo(dir: string): void {
  mkdirSync(dir, { recursive: true });
  execFileSync("git", ["init", "-q"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "test@sigo.sh"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "Sigo Test"], { cwd: dir });
  writeFileSync(join(dir, "README.md"), "# test\n");
  execFileSync("git", ["add", "README.md"], { cwd: dir });
  execFileSync("git", ["commit", "-q", "-m", "initial"], { cwd: dir });
}

async function fetchRoutineDetail(owner: LocalOwnerFetch, routineId: string) {
  const response = await owner("/api/routines/get", { routineId });
  expect(response.status).toBe(200);
  return routineDetailResponseSchema.parse(await response.json());
}

test("on-demand Runtime wakes for requests, Relay webhooks, schedules, and conditions, preserves baselines and dedup across exits and restarts, and returns to idle", async ({
  browser,
}) => {
  test.setTimeout(190_000);
  const root = mkdtempSync("/tmp/sigo-runtime-ondemand-");
  const stateDirectory = join(root, "state");
  const repoDir = join(root, "repo");
  createTempGitRepo(repoDir);
  installScriptedCodingAgent(root);
  let linked: LinkedEnvironment | undefined;

  try {
    linked = await startLinkedEnvironment({
      browser,
      root,
      coreSocket: join(root, "absent-core.sock"),
      env: { SIGO_RUNTIME_IDLE_MS: "1200" },
    });

    const runtimePids = () => activeWorkerPids(linked!.hostDaemon.output(), "Runtime");
    const stops = () => idleStopCount(linked!.hostDaemon.output());

    // 1. Fresh boot has zero Runtime workers running.
    expect(runtimePids()).toEqual([]);

    // 2. User request entrypoint wakes Runtime; discover the scripted model and create a Bot + Routines.
    let owner = await localOwnerFetch(stateDirectory, await linked.hostDaemon.origin);
    const detected = await owner("/api/models/cli/detect", {});
    expect(detected.status).toBe(200);
    await expect.poll(() => runtimePids().length).toBe(1);

    const createdBotRes = await owner("/api/bots/create", {
      name: "Sentinel",
      preset: "blank",
      avatar: { seed: 2, tone: 2 },
    });
    expect(createdBotRes.status).toBe(200);
    const createdBot = z
      .object({ bot: z.object({ id: z.string() }) })
      .parse(await createdBotRes.json());
    const botId = createdBot.bot.id;

    // Create a Webhook Routine registered on the real disposable Service/Relay.
    const createdWhRes = await owner("/api/routines/create", {
      botId,
      name: "Relay Hook",
      instructions: "Inspect incoming webhook payload.",
      trigger: { kind: "webhook" },
    });
    expect(createdWhRes.status).toBe(200);
    const createdWh = z
      .object({
        routine: z.object({ id: z.string() }),
        oneTimeWebhookUrl: z.string(),
      })
      .parse(await createdWhRes.json());
    const webhookRoutineId = createdWh.routine.id;
    const rawWebhookToken = createdWh.oneTimeWebhookUrl.split("/wh/")[1];
    if (!rawWebhookToken) throw new Error("Missing webhook token.");

    // Create a Condition Routine watching `dirty_files >= 1` on `repoDir` (3.5s poll) and arm its baseline at 0.
    const createdCondRes = await owner("/api/routines/create", {
      botId,
      name: "Dirty Repo Watch",
      instructions: "Inspect dirty repository state.",
      trigger: {
        kind: "condition",
        source: { sourceKind: "repository", repoPath: repoDir, metric: "dirty_files" },
        operator: "gte",
        threshold: 1,
        pollIntervalMs: 3_500,
      },
    });
    expect(createdCondRes.status).toBe(200);
    const condRoutineId = z
      .object({ routine: z.object({ id: z.string() }) })
      .parse(await createdCondRes.json()).routine.id;

    const initialCheckRes = await owner("/api/routines/check-conditions", {
      routineId: condRoutineId,
      force: true,
    });
    expect(initialCheckRes.status).toBe(200);
    const armedDetail = await fetchRoutineDetail(owner, condRoutineId);
    expect(armedDetail.routine.conditionState).toMatchObject({
      state: "armed",
      lastValue: 0,
    });

    // Wait for Runtime to idle-exit after setup!
    await expect.poll(stops, { timeout: 15_000 }).toBeGreaterThanOrEqual(1);
    const firstPid = runtimePids()[0];
    if (!firstPid) throw new Error("Missing first Runtime PID.");
    await expect.poll(() => isProcessAlive(firstPid), { timeout: 5_000 }).toBe(false);

    // 3. Due Condition check wakes Runtime on demand WITHOUT wiping the armed baseline!
    const pidsBeforeCondWake = runtimePids().length;
    writeFileSync(join(repoDir, "untracked.txt"), "changed while Runtime was stopped\n");
    await expect
      .poll(() => runtimePids().length, { timeout: 15_000 })
      .toBeGreaterThan(pidsBeforeCondWake);
    await expect
      .poll(async () => (await fetchRoutineDetail(owner, condRoutineId)).routine.conditionState, {
        timeout: 15_000,
      })
      .toMatchObject({ state: "triggered", lastValue: 1 });

    // Disable condition routine (back to idle) and wait for Runtime idle exit.
    await owner("/api/routines/toggle", { routineId: condRoutineId, enabled: false });
    const stopsAfterCondDisable = stops();
    await expect.poll(stops, { timeout: 15_000 }).toBeGreaterThan(stopsAfterCondDisable);

    // 4. Due Schedule Routine wakes Runtime on demand and returns to idle exit!
    // Pick the first whole UTC minute at least ten seconds away so the Runtime
    // has time to exit. This fires once an hour and respects the five-minute floor.
    const minute = Math.ceil((Date.now() + 10_000) / 60_000) % 60;
    const createdSchedRes = await owner("/api/routines/create", {
      botId,
      name: "Short Schedule",
      instructions: "Run quick scheduled check.",
      trigger: { kind: "schedule", scheduleKind: "cron", cron: `${minute} * * * *` },
    });
    expect(createdSchedRes.status).toBe(200);
    const schedRoutine = z
      .object({ routine: z.object({ id: z.string(), nextRunAt: z.number().nullable() }) })
      .parse(await createdSchedRes.json()).routine;
    const initialNextRunAt = schedRoutine.nextRunAt;
    expect(initialNextRunAt).not.toBeNull();

    // Wait for Runtime to idle-exit before the schedule fires.
    const stopsBeforeSched = stops();
    await expect.poll(stops, { timeout: 15_000 }).toBeGreaterThan(stopsBeforeSched);
    const pidsBeforeSchedWake = runtimePids().length;

    // Supervisor wake timer wakes Runtime when nextRunAt arrives and advances the schedule!
    await expect
      .poll(() => runtimePids().length, { timeout: 80_000 })
      .toBeGreaterThan(pidsBeforeSchedWake);
    await expect
      .poll(async () => (await fetchRoutineDetail(owner, schedRoutine.id)).routine.nextRunAt, {
        timeout: 15_000,
      })
      .toBeGreaterThan(initialNextRunAt ?? 0);

    // Disable schedule routine so computer is fully idle except for the Webhook Routine.
    await owner("/api/routines/toggle", { routineId: schedRoutine.id, enabled: false });
    const stopsBeforeWebhook = stops();
    await expect.poll(stops, { timeout: 15_000 }).toBeGreaterThan(stopsBeforeWebhook);
    const pidsBeforeWebhook = runtimePids().length;

    // 5. Real Relay Webhook wakes stopped Runtime, records output, deduplicates across exit AND Host daemon restart!
    const sendWebhook = (deliveryHeader: string) =>
      linked!.site.service.fetch(`/wh/${rawWebhookToken}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-GitHub-Delivery": deliveryHeader,
        },
        body: JSON.stringify({ event: "deploy", id: deliveryHeader }),
      });

    const wh1 = await sendWebhook("wh-e2e-dedup-1");
    expect(wh1.status).toBe(202);
    await expect
      .poll(() => runtimePids().length, { timeout: 15_000 })
      .toBeGreaterThan(pidsBeforeWebhook);
    await expect
      .poll(async () => (await fetchRoutineDetail(owner, webhookRoutineId)).outputs.length, {
        timeout: 15_000,
      })
      .toBe(1);

    // Wait for Runtime to return to idle exit after processing the webhook.
    const stopsAfterWh1 = stops();
    await expect.poll(stops, { timeout: 15_000 }).toBeGreaterThan(stopsAfterWh1);

    // Replay the exact same webhook delivery after Runtime exited -> deduplicated (still 1 output!).
    const wh1Replay = await sendWebhook("wh-e2e-dedup-1");
    expect(wh1Replay.status).toBe(202);
    const stopsAfterReplay = stops();
    await expect.poll(stops, { timeout: 15_000 }).toBeGreaterThan(stopsAfterReplay);
    expect((await fetchRoutineDetail(owner, webhookRoutineId)).outputs.length).toBe(1);

    // 6. Restart the entire Host daemon: Runtime drains/syncs webhook endpoints cleanly, returns to idle,
    //    and still deduplicates the previously processed delivery across Host daemon restart!
    await linked.restartHostDaemon();
    owner = await localOwnerFetch(stateDirectory, await linked.hostDaemon.origin);
    await expect.poll(stops, { timeout: 15_000 }).toBeGreaterThanOrEqual(1);

    const wh1AfterRestart = await sendWebhook("wh-e2e-dedup-1");
    expect(wh1AfterRestart.status).toBe(202);
    const stopsAfterRestartReplay = stops();
    await expect.poll(stops, { timeout: 15_000 }).toBeGreaterThan(stopsAfterRestartReplay);
    expect((await fetchRoutineDetail(owner, webhookRoutineId)).outputs.length).toBe(1);
    const stopsBeforeWh2 = stops();
    await expect.poll(stops, { timeout: 15_000 }).toBeGreaterThan(stopsBeforeWh2);

    // A brand-new webhook delivery after Host daemon restart wakes Runtime and IS processed (outputs -> 2).
    const wh2 = await sendWebhook("wh-e2e-new-2");
    expect(wh2.status).toBe(202);
    await expect
      .poll(async () => (await fetchRoutineDetail(owner, webhookRoutineId)).outputs.length, {
        timeout: 15_000,
      })
      .toBe(2);
    const stopsAfterWh2 = stops();
    await expect.poll(stops, { timeout: 15_000 }).toBeGreaterThan(stopsAfterWh2);
  } finally {
    await cleanUp(
      () => linked?.dispose(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});
