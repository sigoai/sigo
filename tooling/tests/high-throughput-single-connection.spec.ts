import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import {
  applyEnvironmentStreamEvent,
  ENVIRONMENT_STREAM_PATH,
  environmentStreamEventSchema,
  type EnvironmentProjectionState,
} from "../../contexts/environment/src/contract.ts";
import { startCoreFaultProxy, type CoreFaultProxy } from "./core-fault-fixture.ts";
import { cleanUp, evidenceDir, layoutRpc, startCore } from "./core-fixture.ts";
import {
  startLocalEnvironment,
  type LocalEnvironment,
  type LocalOwnerFetch,
} from "./local-environment.ts";
import { clientInstance, openRecordsChannel } from "./records-channel.ts";

// SIGO-264: high-throughput multi-client single-connection and zero steady-state full-catalog read acceptance test:
// 1. Start an isolated core (with real probe.py + two flooding terminals at 512 KiB/s) + protocol counting proxy + real Host daemon;
// 2. Subscribe 6 concurrent clients to /api/environment/stream while performing concurrent read/write operations (layout reads/writes, data-channel take control, and terminal input);
// 3. Verify the supervisor and Runtime each keep one Core control connection and one event subscription,
//    with no additional connections or full terminal.list calls while the clients are active;
// 4. Measure end-to-end latency (p50 / p95) for 30 sequential key inputs to the real probe and real Host daemon RSS memory under high-throughput flooding,
//    and verify /api/core/log connection logs include phase diagnostics with no credentials, terminal contents, or input data.

const hex = (text: string) => Buffer.from(text).toString("hex");

function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Number(sorted[index]!.toFixed(2));
}

function readRssKiB(pid: number): number {
  try {
    const output = execFileSync("ps", ["-o", "rss=", "-p", String(pid)], {
      encoding: "utf8",
      timeout: 5_000,
    }).trim();
    const kib = Number(output);
    return Number.isFinite(kib) ? kib : 0;
  } catch {
    return 0;
  }
}

async function openEnvironmentStream(
  owner: LocalOwnerFetch,
  signal: AbortSignal,
): Promise<{
  state(): EnvironmentProjectionState | undefined;
  eventsCount(): number;
  closed: Promise<void>;
}> {
  const response = await owner(ENVIRONMENT_STREAM_PATH, {}, signal);
  expect(response.status).toBe(200);
  if (!response.body) throw new Error("Missing environment stream body.");

  let state: EnvironmentProjectionState | undefined;
  let eventsCount = 0;
  let resolveSnapshot!: () => void;
  const firstSnapshot = new Promise<void>((resolve) => {
    resolveSnapshot = resolve;
  });

  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  const closed = (async () => {
    let buffer = "";
    try {
      while (!signal.aborted) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += value;
        for (let nl = buffer.indexOf("\n"); nl !== -1; nl = buffer.indexOf("\n")) {
          const line = buffer.slice(0, nl).trim();
          buffer = buffer.slice(nl + 1);
          if (!line) continue;
          const event = environmentStreamEventSchema.parse(JSON.parse(line));
          eventsCount += 1;
          state = applyEnvironmentStreamEvent(state, event).state;
          if (event.kind === "snapshot") resolveSnapshot();
        }
      }
    } catch {
      // Proactively abort the subscription stream during test teardown.
    } finally {
      await reader.cancel().catch(() => undefined);
      reader.releaseLock();
    }
  })();

  await firstSnapshot;
  return {
    state: () => state,
    eventsCount: () => eventsCount,
    closed,
  };
}

test("高吞吐多客户端并发：单共享控制连接、单事件订阅、稳态零全量 terminal.list，记录输入延迟与内存及脱敏连接日志", async () => {
  test.setTimeout(90_000);
  const root = mkdtempSync("/tmp/sigo-throughput-");
  const evidence = evidenceDir("SIGO-264");
  const realCore = Boolean(process.env.SIGO_TEST_HC);
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let proxy: CoreFaultProxy | undefined;
  let env: LocalEnvironment | undefined;
  const streamAbort = new AbortController();

  try {
    core = await startCore(join(root, "core"), "ht-probe", join(root, "upstream.sock"), {
      floods: realCore
        ? [
            { name: "flood-a", history: 2_000, rate: 262_144 },
            { name: "flood-b", history: 2_000, rate: 262_144 },
          ]
        : [],
    });
    proxy = await startCoreFaultProxy(core.socketPath, join(root, "proxy.sock"));
    env = await startLocalEnvironment({ root, coreSocket: proxy.socketPath });
    const owners = await Promise.all(Array.from({ length: 6 }, () => env!.owner()));
    const primaryOwner = owners[0]!;

    // 1. Open 6 independent sessions subscribing to /api/environment/stream concurrently and verify all receive the initial snapshot.
    const clients = await Promise.all(
      owners.map((owner) => openEnvironmentStream(owner, streamAbort.signal)),
    );
    const snapshot = clients[0]!.state();
    expect(snapshot).toBeDefined();
    const coreId = snapshot!.directory.cores[0]!.coreId;

    // 2. Under sustained high-throughput output, record steady-state baseline counts and run concurrent multi-client reads/writes (layout read/write + terminal observation and input).
    await new Promise((resolve) => setTimeout(resolve, 400));
    const beforeSteady = proxy.stats();
    expect(beforeSteady.activeControlConnections).toBe(1);
    expect(beforeSteady.eventChannelsPerConnection).toEqual([1]);
    const listBefore = beforeSteady.methodCounts["terminal.list"] ?? 0;

    const layoutReads = await Promise.all(
      Array.from({ length: 12 }, (_, idx) =>
        owners[idx % owners.length]!("/api/layout", { coreId }),
      ),
    );
    for (const res of layoutReads) expect(res.status).toBe(200);

    // Modify the document once externally to verify concurrent subscriptions and the shared connection keep working properly.
    const doc = (await layoutRpc(core.socketPath, "doc.get")).result as {
      version: number;
      value: { spaces: unknown[] } | null;
    };
    await layoutRpc(core.socketPath, "doc.set", {
      version: doc.version,
      value: { spaces: [...(doc.value?.spaces ?? [])] },
    });

    // 3. Take control of the probe and measure latency for 30 sequential single-key inputs -> probe confirmation under concurrent high-throughput flooding.
    // Take control and input use the data channel (ADR-0028, `/api/terminal/records`), the same path as Web, with no projection other than screen output.
    const records = await openRecordsChannel(env.origin, primaryOwner.cookie);
    const mountId = 1;
    records.send({
      kind: "mount",
      mountId,
      clientInstance,
      visible: true,
      grid: { cols: 80, rows: 24 },
      reference: { environmentId: snapshot!.directory.environmentId, coreId, terminalId: "t7" },
    });
    records.send({ kind: "take", mountId, takeId: 1, cols: 80, rows: 24 });
    const taken = await records.control(mountId, 1);
    expect(taken).toMatchObject({ take: "taken", owner: "self" });
    const streaming = proxy.stats();
    expect(streaming.activeControlConnections).toBe(beforeSteady.activeControlConnections);
    expect(streaming.eventChannelsPerConnection).toEqual([1]);
    expect(streaming.activeTerminalConnections).toBe(1);
    let seq = 0;

    const latenciesMs: number[] = [];
    const alphabet = "abcdefghijklmnopqrstuvwxyz0123";
    const initialProbe = await core.probe();
    let expectedHex = initialProbe.keys;
    for (const ch of alphabet) {
      expectedHex += hex(ch);
      const started = performance.now();
      seq += 1;
      records.send({ kind: "input", mountId, epoch: taken.epoch, seq, data: Buffer.from(ch) });
      await expect
        .poll(async () => (await core!.probe()).keys, { timeout: 5_000, intervals: [5, 10, 20] })
        .toBe(expectedHex);
      latenciesMs.push(performance.now() - started);
    }

    // 4. Complete the steady-state observation window and verify that neither Core session added
    // a connection, an event subscription, or a full terminal directory read.
    await new Promise((resolve) => setTimeout(resolve, 4_000));
    const afterSteady = proxy.stats();
    expect(afterSteady.activeControlConnections).toBe(beforeSteady.activeControlConnections);
    expect(afterSteady.activeTerminalConnections).toBe(streaming.activeTerminalConnections);
    expect(afterSteady.framedConnections).toBe(streaming.framedConnections);
    expect(afterSteady.eventChannelsPerConnection).toEqual([1]);
    expect(afterSteady.methodCounts["terminal.list"] ?? 0).toBe(listBefore);

    // Collect real Host daemon process RSS memory and a redacted connection log sample.
    const hostDaemonRssKiB = readRssKiB(env.hostDaemon.pid!);
    const logRes = await primaryOwner("/api/core/log", {});
    expect(logRes.status).toBe(200);
    const logBody = (await logRes.json()) as { entries: unknown[] };
    const logText = JSON.stringify(logBody);
    // Assert redaction: connection logs never contain input characters, terminal output, or credentials.
    expect(logText).not.toContain("abcdefghijklmnopqrstuvwxyz");
    expect(logText).not.toContain("KEYS[");
    expect(logText).not.toContain("sigo_local_session");

    const metrics = {
      mode: realCore ? "real-isolated-hc" : "protocol-fixture",
      concurrentClients: clients.length,
      floodBytes: realCore
        ? {
            floodA: core.floodBytes?.("flood-a") ?? 0,
            floodB: core.floodBytes?.("flood-b") ?? 0,
          }
        : null,
      activeControlConnections: afterSteady.activeControlConnections,
      activeEventChannels: afterSteady.activeEventChannels,
      terminalListDeltaDuringSteady: (afterSteady.methodCounts["terminal.list"] ?? 0) - listBefore,
      methodCounts: afterSteady.methodCounts,
      inputSamples: latenciesMs.length,
      inputEchoLatencyMs: {
        p50: percentile(latenciesMs, 50),
        p95: percentile(latenciesMs, 95),
        max: Number(Math.max(...latenciesMs).toFixed(2)),
      },
      hostDaemonRssMiB: Number((hostDaemonRssKiB / 1024).toFixed(2)),
      probePidUnchanged: (await core.probe()).pid === initialProbe.pid,
      coreLogSample: logBody.entries.slice(0, 8),
    };
    writeFileSync(join(evidence, "high-throughput-metrics.json"), JSON.stringify(metrics, null, 2));

    // Every input received an acceptance receipt from Host daemon (written into core).
    expect(
      records.records.filter(
        (record) =>
          record.kind === "input_receipt" &&
          record.mountId === mountId &&
          record.result === "accepted",
      ),
    ).toHaveLength(alphabet.length);
    records.close();
  } finally {
    streamAbort.abort();
    await cleanUp(
      () => env?.dispose(),
      () => proxy?.stop(),
      () => core?.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});
