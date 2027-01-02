import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { expect, type Browser, type Page } from "@playwright/test";
import { z } from "zod";

import { createdPersonalAccessTokenSchema } from "../../contexts/accounts/src/contract.ts";
import { terminalDirectorySchema } from "../../contexts/terminals/src/contract.ts";
import { workspaceSchema } from "../../contexts/workspaces/src/contract.ts";
import {
  computeLatencyStats,
  type HostDaemonBenchmarkRun,
  type RealClientRestartOutcome,
  type RealClientRestartPath,
} from "../bench/host-daemon-memory-metrics.ts";
import { captureScreen, type startCore } from "./core-fixture.ts";
import {
  createDevice,
  openTestChannel,
  type TestEnvironmentChannel,
  type TestDevice,
} from "./environment-client.ts";
import { runSigoCapture } from "./host-daemon-fixture.ts";
import {
  measureInputReceipts,
  openMeasuredLocalChannel,
  openMeasuredRelayChannel,
  sampleMedianTreeMemory,
  sampleProcessTreeMemory,
  startPeakMemoryMonitor,
  type MeasuredRecordsChannel,
} from "./host-daemon-memory-benchmark-helpers.ts";
import type { LinkedEnvironment } from "./linked-environment.ts";
import { localOwnerFetch } from "./local-environment.ts";
import { clientInstance } from "./records-channel.ts";
import { waitForScene } from "./scene-fixture.ts";

type IsolatedCore = Awaited<ReturnType<typeof startCore>>;

const botListResponseSchema = z.object({
  bots: z.array(z.object({ id: z.string(), name: z.string() })),
});

const botCreateResponseSchema = z.object({
  bot: z.object({ id: z.string(), name: z.string() }),
});

const routineListResponseSchema = z.object({
  routines: z.array(z.object({ id: z.string(), name: z.string(), enabled: z.boolean() })),
});

const queuedWriteSchema = z.object({
  id: z.string(),
  mutationId: z.string(),
  queued: z.literal(true),
});

export interface BenchmarkWorkspaceState {
  workspaceId: string;
  token: string;
}

/** Remove benchmark Bot and Routines so `workbenchClosed` always starts from zero configured tasks. */
export async function clearConfiguredBackground(stateDir: string, origin: string): Promise<void> {
  const owner = await localOwnerFetch(stateDir, origin);
  const existingBotsRes = await owner("/api/bots");
  if (existingBotsRes.status !== 200) return;
  const existingBots = botListResponseSchema.parse(await existingBotsRes.json()).bots;
  for (const bot of existingBots) {
    if (bot.name !== "BenchIdleBot") continue;
    const routinesRes = await owner("/api/routines", { botId: bot.id });
    if (routinesRes.status === 200) {
      const routines = routineListResponseSchema.parse(await routinesRes.json()).routines;
      for (const routine of routines) {
        await owner("/api/routines/delete", { routineId: routine.id });
      }
    }
    await owner("/api/bots/delete", { botId: bot.id });
  }
}

/** Ensure one idle Bot + two future/idle Routines (Schedule + Webhook) exist in `bots.sqlite`. */
export async function ensureConfiguredBackgroundIdle(
  stateDir: string,
  origin: string,
): Promise<{ botsCount: number; routinesCount: number }> {
  const owner = await localOwnerFetch(stateDir, origin);
  const existingBotsRes = await owner("/api/bots");
  expect(existingBotsRes.status).toBe(200);
  const existingBots = botListResponseSchema.parse(await existingBotsRes.json()).bots;
  let botId = existingBots.find((bot) => bot.name === "BenchIdleBot")?.id;
  if (!botId) {
    const createBotRes = await owner("/api/bots/create", {
      name: "BenchIdleBot",
      preset: "blank",
      avatar: { seed: 2, tone: 1 },
    });
    expect(createBotRes.status).toBe(200);
    botId = botCreateResponseSchema.parse(await createBotRes.json()).bot.id;
  }

  const existingRoutinesRes = await owner("/api/routines", { botId });
  expect(existingRoutinesRes.status).toBe(200);
  let routines = routineListResponseSchema.parse(await existingRoutinesRes.json()).routines;

  if (!routines.some((item) => item.name === "Bench future schedule")) {
    const scheduleRes = await owner("/api/routines/create", {
      botId,
      name: "Bench future schedule",
      instructions: "Idle scheduled check used for Host daemon memory benchmarking.",
      trigger: {
        kind: "schedule",
        scheduleKind: "interval",
        intervalMs: 24 * 60 * 60 * 1000,
      },
      enabled: true,
    });
    expect(scheduleRes.status).toBe(200);
  }

  if (!routines.some((item) => item.name === "Bench idle webhook")) {
    const webhookRes = await owner("/api/routines/create", {
      botId,
      name: "Bench idle webhook",
      instructions: "Idle webhook listener used for Host daemon memory benchmarking.",
      trigger: { kind: "webhook" },
      enabled: true,
    });
    expect(webhookRes.status).toBe(200);
  }

  const finalBots = botListResponseSchema.parse(await (await owner("/api/bots")).json()).bots;
  routines = routineListResponseSchema.parse(
    await (await owner("/api/routines", { botId })).json(),
  ).routines;
  expect(finalBots.length).toBeGreaterThanOrEqual(1);
  expect(routines.length).toBeGreaterThanOrEqual(2);
  return { botsCount: finalBots.length, routinesCount: routines.length };
}

/** Create the benchmark Workspace and PAT once on the disposable test Service. */
export async function ensureBenchmarkWorkspace(
  environment: LinkedEnvironment,
  existing: BenchmarkWorkspaceState | undefined,
): Promise<BenchmarkWorkspaceState> {
  if (existing) return existing;
  const headers = {
    Authorization: `Bearer ${environment.owner.sessionToken}`,
    "Content-Type": "application/json",
  };
  const created = await environment.site.service.fetch("/v1/workspaces", {
    method: "POST",
    headers,
    body: JSON.stringify({ name: "Benchmark", key: "BMK", address: "benchmark", color: "tile-1" }),
  });
  expect(created.status).toBe(201);
  const { id: workspaceId } = workspaceSchema.parse(await created.json());

  const issued = await environment.site.service.fetch("/api/auth/personal-access-token/create", {
    method: "POST",
    headers,
    body: JSON.stringify({ name: "Host daemon benchmark", expiresInDays: 30 }),
  });
  expect(issued.status).toBe(200);
  const { token } = createdPersonalAccessTokenSchema.parse(await issued.json());
  return { workspaceId, token };
}

/** Queue offline Workspace writes while Service is paused, then observe drain with Workbench closed. */
export async function runWorkspaceOutboxScenario(params: {
  environment: LinkedEnvironment;
  workspace: BenchmarkWorkspaceState;
  root: string;
  daemonPid: number;
  executable: string;
  iteration: number;
}): Promise<HostDaemonBenchmarkRun["scenarios"]["workspaceOutboxPending"]> {
  const { environment, workspace, root, daemonPid, executable, iteration } = params;
  const cliEnv: NodeJS.ProcessEnv = {
    ...environment.env,
    SIGO_TOKEN: workspace.token,
    SIGO_WORKSPACE: "BMK",
  };

  // Warm the local Workspace replica so the Workspace is cached before pausing the Service.
  await expect
    .poll(() => runSigoCapture(cliEnv, ["task", "list", "--json"], "", executable).code, {
      timeout: 15_000,
    })
    .toBe(0);

  const titleA = `Bench outbox write ${iteration}-a`;
  const titleB = `Bench outbox write ${iteration}-b`;
  let beforeDrain = await sampleProcessTreeMemory(daemonPid);

  await environment.site.service.restart(async () => {
    const first = runSigoCapture(
      cliEnv,
      ["task", "create", titleA, "--no-wait", "--json"],
      "",
      executable,
    );
    expect(first.code, first.output).toBe(0);
    queuedWriteSchema.parse(JSON.parse(first.stdout));

    const second = runSigoCapture(
      cliEnv,
      ["task", "create", titleB, "--no-wait", "--json"],
      "",
      executable,
    );
    expect(second.code, second.output).toBe(0);
    queuedWriteSchema.parse(JSON.parse(second.stdout));

    beforeDrain = await sampleProcessTreeMemory(daemonPid);
  });

  const peakMonitor = startPeakMemoryMonitor(daemonPid);
  const drainStartedAt = performance.now();
  const daemonlessEnv: NodeJS.ProcessEnv = {
    ...cliEnv,
    SIGO_STATE_DIR: join(root, `daemonless-outbox-${iteration}`),
  };
  let drainedWithoutWorkbench = false;
  let drainElapsedMs: number | null = null;
  try {
    await expect
      .poll(
        () => {
          const listed = runSigoCapture(daemonlessEnv, ["task", "list", "--json"], "", executable);
          return (
            listed.code === 0 && listed.stdout.includes(titleA) && listed.stdout.includes(titleB)
          );
        },
        { timeout: 30_000, intervals: [200] },
      )
      .toBe(true);
    drainElapsedMs = Math.round((performance.now() - drainStartedAt) * 100) / 100;
    drainedWithoutWorkbench = true;
  } finally {
    await sleep(500);
  }
  const peak = await peakMonitor.stop();
  const afterDrain = await sampleProcessTreeMemory(daemonPid);

  // `site.service.restart()` also restarts the local Relay worker; wait until Relay routes a Secure channel again.
  await expect(async () => {
    const probeDevice = await createDevice();
    const { session } = await openTestChannel(environment.target, probeDevice);
    session.close();
  }).toPass({ timeout: 25_000 });

  return {
    queuedMutations: 2,
    drainedWithoutWorkbench,
    drainElapsedMs,
    beforeDrain,
    afterDrain,
    peakPrimaryMiB: peak.primaryMiB,
    peakRssMiB: peak.rssMiB,
  };
}

/** Mount probe + two 128 KiB/s floods on local and Relay, sample peak memory and input receipts. */
export async function runSustainedOutputScenario(params: {
  environment: LinkedEnvironment;
  root: string;
  core: IsolatedCore;
  device: TestDevice;
  session: TestEnvironmentChannel;
  daemonPid: number;
  receiptSamples: number;
}): Promise<HostDaemonBenchmarkRun["scenarios"]["sustainedOutput"]> {
  const { environment, root, core, device, session, daemonPid, receiptSamples } = params;
  const idleBeforeLoad = await sampleProcessTreeMemory(daemonPid);
  const origin = await environment.hostDaemon.origin;
  const owner = await localOwnerFetch(join(root, "state"), origin);
  const directory = terminalDirectorySchema.parse(await (await owner("/api/terminals")).json());
  const coreId = directory.cores[0]?.coreId;
  if (!coreId) throw new Error("Missing isolated Core in terminal directory.");

  const probeRef = { environmentId: environment.target.environmentId, coreId, terminalId: "t7" };
  const initialProbe = await core.probe();
  let expectedKeys = initialProbe.keys;

  const peakMonitor = startPeakMemoryMonitor(daemonPid);
  const local = await openMeasuredLocalChannel(origin, owner.cookie);
  const relay = await openMeasuredRelayChannel(environment.target, device, session);
  try {
    for (const channel of [local, relay]) {
      channel.send({
        kind: "mount",
        mountId: 1,
        clientInstance,
        visible: true,
        grid: { cols: 80, rows: 24 },
        reference: probeRef,
      });
      for (const [index, address] of core.floodAddresses.entries()) {
        channel.send({
          kind: "mount",
          mountId: index + 2,
          clientInstance,
          visible: true,
          grid: { cols: 80, rows: 24 },
          reference: {
            environmentId: environment.target.environmentId,
            coreId,
            terminalId: address,
          },
        });
      }
      await channel.waitForOutput(1, (buf) => buf.toString().includes("KEYS["));
      for (let index = 0; index < core.floodAddresses.length; index++) {
        await channel.waitForOutput(index + 2, (buf) => buf.byteLength > 0);
      }
    }

    // Sustain 2x 128 KiB/s multi-terminal output across both channels before timing input receipts.
    await sleep(1_500);

    const localResult = await measureInputReceipts(local, 1, receiptSamples, 1, 1);
    expectedKeys += localResult.expectedHexAdded;
    const relayResult = await measureInputReceipts(relay, 1, receiptSamples, 2, 1);
    expectedKeys += relayResult.expectedHexAdded;

    await expect
      .poll(async () => (await core.probe()).keys, { timeout: 10_000 })
      .toBe(expectedKeys);
    expect((await core.probe()).pid).toBe(initialProbe.pid);

    const loaded = await sampleProcessTreeMemory(daemonPid);
    const peakMemory = await peakMonitor.stop();
    return {
      terminalCount: 1 + core.floodAddresses.length,
      floodTerminalCount: core.floodAddresses.length,
      floodRateBytesPerSec: 128 * 1024,
      idleBeforeLoad,
      loaded,
      peakMemory,
      inputReceiptMs: {
        local: computeLatencyStats(localResult.latenciesMs),
        relay: computeLatencyStats(relayResult.latenciesMs),
      },
    };
  } finally {
    await peakMonitor.stop().catch(() => undefined);
    local.close();
    relay.close();
  }
}

async function waitForChannelClose(closed: Promise<void>, timeoutMs = 15_000): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      closed,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(
          () => reject(new Error(`Timed out waiting ${timeoutMs} ms for channel disconnect.`)),
          timeoutMs,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function measureExplicitChannelReattach(params: {
  label: "Local" | "Relay";
  openChannel: () => Promise<MeasuredRecordsChannel>;
  reference: { environmentId: string; coreId: string; terminalId: string };
  takeId: number;
  markerChar: string;
  disconnectedAt: number;
}): Promise<number> {
  const channel = await params.openChannel();
  try {
    channel.send({
      kind: "mount",
      mountId: 1,
      clientInstance,
      visible: true,
      grid: { cols: 80, rows: 24 },
      reference: params.reference,
    });
    await channel.waitForOutput(1, (buf) => buf.toString().includes("KEYS["));
    const controlPromise = channel.waitForControl(1, params.takeId);
    channel.send({ kind: "take", mountId: 1, takeId: params.takeId, cols: 80, rows: 24 });
    const control = await controlPromise;
    const receiptPromise = channel.waitForInputReceipt(1, 1);
    channel.send({
      kind: "input",
      mountId: 1,
      epoch: control.epoch,
      seq: 1,
      data: Buffer.from(params.markerChar, "ascii"),
    });
    const receipt = await receiptPromise;
    if (receipt.record.result !== "accepted") {
      throw new Error(`${params.label} reattach receipt rejected: ${receipt.record.result}`);
    }
    return Math.max(0, receipt.receivedAt - params.disconnectedAt);
  } finally {
    channel.close();
  }
}

/** Measure explicit script reattachment (local + Relay channels reopened after daemon restart). */
export async function runScriptExplicitReattachScenario(params: {
  environment: LinkedEnvironment;
  root: string;
  core: IsolatedCore;
  device: TestDevice;
  session: TestEnvironmentChannel;
  samples: number;
}): Promise<HostDaemonBenchmarkRun["scenarios"]["ordinaryRestart"]["scriptExplicitReattach"]> {
  const { environment, root, core, device, session, samples } = params;
  const localLatencies: number[] = [];
  const relayLatencies: number[] = [];
  const combinedLatencies: number[] = [];
  let probePidPreserved = true;

  for (let index = 0; index < samples; index++) {
    const origin = await environment.hostDaemon.origin;
    const owner = await localOwnerFetch(join(root, "state"), origin);
    const directory = terminalDirectorySchema.parse(await (await owner("/api/terminals")).json());
    const coreId = directory.cores[0]?.coreId;
    if (!coreId) throw new Error("Missing isolated Core.");
    const reference = { environmentId: environment.target.environmentId, coreId, terminalId: "t7" };

    const before = await core.probe();
    const previous = await openMeasuredRelayChannel(environment.target, device, session);
    previous.send({
      kind: "mount",
      mountId: 1,
      clientInstance,
      visible: true,
      reference,
      grid: { cols: 80, rows: 24 },
    });
    await previous.waitForOutput(1, (buf) => buf.toString().includes("KEYS["));

    const restarting = environment.restartHostDaemon();
    await waitForChannelClose(previous.closed);
    const disconnectedAt = performance.now();
    await restarting;

    const nextOrigin = await environment.hostDaemon.origin;
    const nextOwner = await localOwnerFetch(join(root, "state"), nextOrigin);

    const [localMs, relayMs] = await Promise.all([
      measureExplicitChannelReattach({
        label: "Local",
        openChannel: () => openMeasuredLocalChannel(nextOrigin, nextOwner.cookie),
        reference,
        takeId: 1,
        markerChar: "L",
        disconnectedAt,
      }),
      measureExplicitChannelReattach({
        label: "Relay",
        openChannel: () => openMeasuredRelayChannel(environment.target, device, session),
        reference,
        takeId: 2,
        markerChar: "R",
        disconnectedAt,
      }),
    ]);
    localLatencies.push(localMs);
    relayLatencies.push(relayMs);
    combinedLatencies.push(Math.max(localMs, relayMs));

    const after = await core.probe();
    if (after.pid !== before.pid) probePidPreserved = false;
  }

  return {
    local: computeLatencyStats(localLatencies),
    relay: computeLatencyStats(relayLatencies),
    combined: computeLatencyStats(combinedLatencies),
    probePidPreserved,
  };
}

async function hasCanvasTextProbe(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const host: unknown = Reflect.get(window, "sigoTerminalScreen");
    return Boolean(
      host && typeof host === "object" && typeof Reflect.get(host, "screenText") === "function",
    );
  });
}

async function openWorkbenchTerminalPage(
  page: Page,
  environment: LinkedEnvironment,
  _kind: "local" | "relay",
) {
  const screen = await captureScreen(page);
  await environment.signIn(page);
  await page.goto(environment.remoteHref, { waitUntil: "domcontentloaded", timeout: 15_000 });
  await environment.confirmDevices(page);
  const link = page.getByRole("link", { name: "memory-probe" });
  await link.waitFor({ state: "visible", timeout: 15_000 });
  await link.click({ timeout: 15_000 });
  await waitForScene(page, { until: "interactive", target: page.locator("body") });
  const canReadCanvas = await hasCanvasTextProbe(page);
  if (canReadCanvas) {
    await expect.poll(screen, { timeout: 15_000 }).toContain("KEYS[");
  }
  return { screen, canReadCanvas };
}

async function measureSingleRealClientRestart(params: {
  browser: Browser;
  environment: LinkedEnvironment;
  core: IsolatedCore;
  device: TestDevice;
  session: TestEnvironmentChannel;
  kind: "local" | "relay";
  sampleIndex: number;
}): Promise<{ outcome: RealClientRestartOutcome; probePidPreserved: boolean }> {
  const { browser, environment, core, device, session, kind, sampleIndex } = params;
  const context = await browser.newContext();
  const page = await context.newPage();
  const authState: { status: number | null; afterRestart: boolean } = {
    status: null,
    afterRestart: false,
  };
  page.on("response", (response) => {
    if (!authState.afterRestart) return;
    if (response.status() === 401 || response.status() === 403) {
      authState.status ??= response.status();
    }
  });

  try {
    console.log(`[bench] realClient(${kind}) #${sampleIndex}: opening workbench page`);
    const { screen, canReadCanvas } = await openWorkbenchTerminalPage(page, environment, kind);
    const before = await core.probe();
    const watcher = await openMeasuredRelayChannel(environment.target, device, session);

    console.log(`[bench] realClient(${kind}) #${sampleIndex}: restarting Host daemon`);
    const restarting = environment.restartHostDaemon();
    await waitForChannelClose(watcher.closed);
    const disconnectedAt = performance.now();
    await restarting;
    authState.afterRestart = true;
    console.log(
      `[bench] realClient(${kind}) #${sampleIndex}: Host daemon back up, awaiting auto-reconnect`,
    );

    const markerChar = String.fromCharCode(65 + (sampleIndex % 20));
    const markerHex = Buffer.from(markerChar, "ascii").toString("hex");
    const banner = page.locator(
      '[data-slot="workbench-connection-banner"][data-scope="client_transport"]',
    );
    const recoveryTimeoutMs = kind === "local" ? 8_000 : 25_000;
    const deadline = Date.now() + recoveryTimeoutMs;

    try {
      while (Date.now() < deadline) {
        if (kind === "local" && authState.status !== null && Date.now() > deadline - 4_000) {
          return {
            outcome: {
              recovered: false,
              outcome: "auth_lost",
              elapsedMs: null,
              detail: `Local workbench session rejected with HTTP ${authState.status} after Host daemon restart (ephemeral local-owner secret rotated).`,
            },
            probePidPreserved: (await core.probe()).pid === before.pid,
          };
        }
        const bannerCount = await banner.count();
        if (bannerCount === 0) {
          const outputRegion = page.getByRole("region", { name: "Terminal screen" });
          const visible = await outputRegion.isVisible().catch(() => false);
          const gated = visible
            ? await outputRegion.getAttribute("data-recovery-gated").catch(() => "true")
            : "true";
          const paneScope = visible
            ? await outputRegion.getAttribute("data-pane-scope").catch(() => "paused")
            : "paused";
          if (visible && gated !== "true" && paneScope !== "paused") {
            const keysBeforeInput = (await core.probe()).keys;
            await outputRegion.click({ timeout: 2_000 }).catch(() => undefined);
            await outputRegion.press("Enter", { timeout: 2_000 }).catch(() => undefined);
            await page.keyboard.type(markerChar);
            const expectedSuffix = keysBeforeInput + markerHex;
            let delivered = false;
            const verifyUntil = Date.now() + 3_000;
            while (Date.now() < verifyUntil) {
              const probeNow = await core.probe();
              if (probeNow.keys.includes(expectedSuffix)) {
                delivered = true;
                break;
              }
              await sleep(25);
            }
            if (delivered) {
              const elapsedMs = Math.round((performance.now() - disconnectedAt) * 100) / 100;
              if (canReadCanvas) {
                await expect.poll(screen, { timeout: 5_000 }).toContain(markerHex);
              }
              return {
                outcome: {
                  recovered: true,
                  outcome: "recovered",
                  elapsedMs,
                  detail: `${kind} Workbench page auto-reconnected to the original PTY without manual reload.`,
                },
                probePidPreserved: (await core.probe()).pid === before.pid,
              };
            }
          }
        }
        await sleep(50);
      }
      const outcomeKind = authState.status !== null ? "auth_lost" : "timeout";
      return {
        outcome: {
          recovered: false,
          outcome: outcomeKind,
          elapsedMs: null,
          detail:
            authState.status !== null
              ? `${kind} Workbench received HTTP ${authState.status} and did not auto-recover within ${recoveryTimeoutMs} ms.`
              : `${kind} Workbench did not auto-recover within ${recoveryTimeoutMs} ms.`,
        },
        probePidPreserved: (await core.probe()).pid === before.pid,
      };
    } catch (error) {
      return {
        outcome: {
          recovered: false,
          outcome: "error",
          elapsedMs: null,
          detail: error instanceof Error ? error.message : String(error),
        },
        probePidPreserved: (await core.probe()).pid === before.pid,
      };
    }
  } finally {
    await context.close();
  }
}

/** Measure real browser Workbench auto-reconnect across ordinary Host daemon restarts (record-only). */
export async function runRealClientAutoReconnectScenario(params: {
  browser: Browser;
  environment: LinkedEnvironment;
  core: IsolatedCore;
  device: TestDevice;
  session: TestEnvironmentChannel;
  samples: number;
}): Promise<HostDaemonBenchmarkRun["scenarios"]["ordinaryRestart"]["realClientAutoReconnect"]> {
  const { browser, environment, core, device, session, samples } = params;
  const previousPort = environment.env.SIGO_PORT;
  // Pin the local listening port across restarts to match an OS-managed Host daemon.
  environment.env.SIGO_PORT = new URL(await environment.hostDaemon.origin).port;

  const collectPath = async (kind: "local" | "relay"): Promise<RealClientRestartPath> => {
    const outcomes: RealClientRestartOutcome[] = [];
    const latencies: number[] = [];
    let probePidPreserved = true;
    for (let index = 0; index < samples; index++) {
      const result = await measureSingleRealClientRestart({
        browser,
        environment,
        core,
        device,
        session,
        kind,
        sampleIndex: index,
      });
      outcomes.push(result.outcome);
      if (result.outcome.recovered && result.outcome.elapsedMs !== null) {
        latencies.push(result.outcome.elapsedMs);
      }
      if (!result.probePidPreserved) probePidPreserved = false;
    }
    return {
      attempts: samples,
      recoveredCount: outcomes.filter((item) => item.recovered).length,
      latencyMs: computeLatencyStats(latencies),
      outcomes,
      probePidPreserved,
    };
  };

  try {
    const local = await collectPath("local");
    const relay = await collectPath("relay");
    return { local, relay };
  } finally {
    environment.env.SIGO_PORT = previousPort ?? "0";
  }
}

export { sampleMedianTreeMemory };
