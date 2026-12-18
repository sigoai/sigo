import { execFile } from "node:child_process";
import { readFile, stat } from "node:fs/promises";
import os from "node:os";
import { basename, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { z } from "zod";

import {
  decodeDownstreamRecord,
  encodeTerminalRecords,
  TERMINAL_RECORDS_PATH,
  TERMINAL_RECORDS_PROTOCOL,
  TerminalRecordReader,
  type ControlRecord,
  type DownstreamRecord,
  type InputReceipt,
  type UpstreamRecord,
} from "../../contexts/terminals/src/contract.ts";
import {
  encodeOpenHeader,
  METHOD_TERMINAL_RECORDS,
} from "../../packages/daemon-protocol/src/index.ts";
import {
  aggregateTreeMemory,
  collectProcessTree,
  parsePsSnapshot,
  parseSmapsRollup,
  parseVmmapSummary,
  primaryMetricForPlatform,
  type BuildLabel,
  type BuildMetadata,
  type MemorySample,
  type PrimaryMemoryMetric,
  type ProcessMemorySample,
} from "../bench/host-daemon-memory-metrics.ts";
import {
  openTestChannel,
  type EnvironmentTarget,
  type TestEnvironmentChannel,
  type TestDevice,
} from "./environment-client.ts";

const runExecFile = promisify(execFile);
const VMMAP_MAX_BUFFER = 16 * 1024 * 1024;
const MIB = 1024 * 1024;
const KIB = 1024;

export type SupportedPlatform = "darwin" | "linux";

export function supportedPlatform(): SupportedPlatform {
  if (process.platform === "darwin" || process.platform === "linux") return process.platform;
  throw new Error(`Unsupported benchmark platform: ${process.platform}. Expected darwin or linux.`);
}

async function readProcessTreeEntries(rootPid: number) {
  const { stdout } = await runExecFile("ps", ["-Ao", "pid=,ppid=,rss=,comm="], {
    maxBuffer: 4 * MIB,
  });
  return collectProcessTree(parsePsSnapshot(stdout), rootPid);
}

async function readPrimaryMemoryBytes(
  platform: SupportedPlatform,
  pid: number,
): Promise<number | null> {
  try {
    if (platform === "linux") {
      const content = await readFile(`/proc/${pid}/smaps_rollup`, "utf8");
      return parseSmapsRollup(content)?.pssBytes ?? null;
    }
    const { stdout } = await runExecFile("vmmap", ["-summary", String(pid)], {
      maxBuffer: VMMAP_MAX_BUFFER,
    });
    return parseVmmapSummary(stdout)?.physicalBytes ?? null;
  } catch {
    // Transient child workers can exit while sampling; count them as skipped rather than aborting.
    return null;
  }
}

/** Sample whole-process-tree memory with exact raw byte totals alongside the schema-compatible `MemorySample`. */
export async function sampleProcessTreeMemoryDetailed(rootPid: number): Promise<{
  readonly sample: MemorySample;
  readonly primaryBytes: number;
  readonly rssBytes: number;
}> {
  const platform = supportedPlatform();
  const tree = await readProcessTreeEntries(rootPid);
  const samples: ProcessMemorySample[] = await Promise.all(
    tree.map(async (entry) => ({
      pid: entry.pid,
      rssKiB: entry.rssKiB,
      primaryBytes: await readPrimaryMemoryBytes(platform, entry.pid),
    })),
  );
  const primaryBytes = samples.reduce((sum, item) => sum + (item.primaryBytes ?? 0), 0);
  const rssBytes = samples.reduce((sum, item) => sum + item.rssKiB * KIB, 0);
  return {
    sample: aggregateTreeMemory(platform, samples),
    primaryBytes,
    rssBytes,
  };
}

/** Sample whole-process-tree memory (macOS physical footprint or Linux PSS, plus RSS). */
export async function sampleProcessTreeMemory(rootPid: number): Promise<MemorySample> {
  return (await sampleProcessTreeMemoryDetailed(rootPid)).sample;
}

/** Take `count` samples separated by `intervalMs` and return the median by exact primary bytes. */
export async function sampleMedianTreeMemoryDetailed(
  rootPid: number,
  count = 3,
  intervalMs = 400,
): Promise<{
  readonly sample: MemorySample;
  readonly primaryBytes: number;
  readonly rssBytes: number;
  readonly sampleCount: number;
}> {
  const samples: Array<{
    readonly sample: MemorySample;
    readonly primaryBytes: number;
    readonly rssBytes: number;
  }> = [];
  for (let index = 0; index < count; index++) {
    if (index > 0) await new Promise((resolve) => setTimeout(resolve, intervalMs));
    samples.push(await sampleProcessTreeMemoryDetailed(rootPid));
  }
  const sorted = samples.toSorted((a, b) => a.primaryBytes - b.primaryBytes);
  const median = sorted[Math.floor(sorted.length / 2)];
  if (!median) throw new Error("Failed to capture process tree memory sample.");
  return { ...median, sampleCount: samples.length };
}

/** Take `count` samples separated by `intervalMs` and return the sample with median primary MiB. */
export async function sampleMedianTreeMemory(
  rootPid: number,
  count = 3,
  intervalMs = 400,
): Promise<{ sample: MemorySample; sampleCount: number }> {
  const median = await sampleMedianTreeMemoryDetailed(rootPid, count, intervalMs);
  return { sample: median.sample, sampleCount: median.sampleCount };
}

/**
 * Wait until the Host daemon process tree reaches steady-state idle after restart:
 * at least `minWaitMs` elapsed (allowing Relay boot wakes and idle exit timers to run)
 * and the exact set of descendant PIDs has stayed unchanged for `stableWindowMs`,
 * bounded by `maxWaitMs`.
 */
export async function waitForProcessTreeSteadyIdle(
  rootPid: number,
  options: {
    readonly minWaitMs: number;
    readonly stableWindowMs: number;
    readonly maxWaitMs: number;
    readonly pollIntervalMs?: number;
  },
): Promise<{ readonly settled: boolean; readonly elapsedMs: number; readonly processes: number }> {
  const pollIntervalMs = options.pollIntervalMs ?? 300;
  const startedAt = performance.now();
  let lastSignature = "";
  let stableSince = startedAt;
  let lastCount = 0;

  while (true) {
    const tree = await readProcessTreeEntries(rootPid);
    const now = performance.now();
    const signature = tree
      .map((entry) => entry.pid)
      .toSorted((a, b) => a - b)
      .join(",");
    lastCount = tree.length;
    if (signature !== lastSignature) {
      lastSignature = signature;
      stableSince = now;
    }
    const elapsedMs = now - startedAt;
    const stableForMs = now - stableSince;
    if (elapsedMs >= options.minWaitMs && stableForMs >= options.stableWindowMs) {
      return { settled: true, elapsedMs: Math.round(elapsedMs * 100) / 100, processes: lastCount };
    }
    if (elapsedMs >= options.maxWaitMs) {
      return { settled: false, elapsedMs: Math.round(elapsedMs * 100) / 100, processes: lastCount };
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, pollIntervalMs));
  }
}

export interface PeakMemoryResult {
  readonly primaryMetric: PrimaryMemoryMetric;
  readonly primaryMiB: number;
  readonly rssMiB: number;
  readonly sampleCount: number;
}

/** Continuously track whole-process-tree peak RSS and peak primary footprint during a workload. */
export function startPeakMemoryMonitor(rootPid: number): {
  stop(): Promise<PeakMemoryResult>;
} {
  const platform = supportedPlatform();
  const state = { stopped: false };
  let peakPrimaryMiB = 0;
  let peakRssMiB = 0;
  let sampleCount = 0;

  const rssTimer = setInterval(() => {
    if (state.stopped) return;
    void readProcessTreeEntries(rootPid)
      .then((tree) => {
        if (state.stopped || tree.length === 0) return;
        const rssMiB =
          Math.round((tree.reduce((sum, entry) => sum + entry.rssKiB, 0) / KIB) * 100) / 100;
        if (rssMiB > peakRssMiB) peakRssMiB = rssMiB;
      })
      .catch(() => undefined);
  }, 100);

  const primaryLoop = (async () => {
    while (!state.stopped) {
      try {
        const sample = await sampleProcessTreeMemory(rootPid);
        sampleCount += 1;
        if (sample.primaryMiB > peakPrimaryMiB) peakPrimaryMiB = sample.primaryMiB;
        if (sample.rssMiB > peakRssMiB) peakRssMiB = sample.rssMiB;
      } catch {
        // Ignore transient process-tree errors if daemon is shutting down.
      }
      if (state.stopped) break;
      await new Promise((resolve) => setTimeout(resolve, 350));
    }
  })();

  return {
    async stop() {
      state.stopped = true;
      clearInterval(rssTimer);
      await primaryLoop;
      if (sampleCount === 0) {
        const fallback = await sampleProcessTreeMemory(rootPid);
        peakPrimaryMiB = Math.max(peakPrimaryMiB, fallback.primaryMiB);
        peakRssMiB = Math.max(peakRssMiB, fallback.rssMiB);
        sampleCount = 1;
      }
      return {
        primaryMetric: primaryMetricForPlatform(platform),
        primaryMiB: peakPrimaryMiB,
        rssMiB: peakRssMiB,
        sampleCount,
      };
    },
  };
}

export interface MeasuredRecordsChannel {
  readonly closed: Promise<void>;
  readonly carrierConnectedAt: number;
  send(...upstream: UpstreamRecord[]): void;
  output(mountId: number): Buffer;
  waitForControl(mountId: number, takeId: number, timeoutMs?: number): Promise<ControlRecord>;
  waitForInputReceipt(
    mountId: number,
    seq: number,
    timeoutMs?: number,
  ): Promise<{ record: InputReceipt; receivedAt: number }>;
  waitForOutput(
    mountId: number,
    predicate: (buffer: Buffer) => boolean,
    timeoutMs?: number,
  ): Promise<number>;
  close(): void;
}

function createMeasuredClient(
  transport: { send(bytes: Uint8Array): void; close(): void },
  carrierConnectedAt: number,
): Omit<MeasuredRecordsChannel, "closed"> & { receive(bytes: Uint8Array): void } {
  const reader = new TerminalRecordReader(decodeDownstreamRecord);
  const outputChunks = new Map<number, Buffer[]>();
  const controls = new Map<string, ControlRecord>();
  const controlWaiters = new Map<string, (record: ControlRecord) => void>();
  const receipts = new Map<string, { record: InputReceipt; receivedAt: number }>();
  const receiptWaiters = new Map<
    string,
    (event: { record: InputReceipt; receivedAt: number }) => void
  >();
  const outputWaiters = new Set<{
    mountId: number;
    predicate: (buffer: Buffer) => boolean;
    resolve: (at: number) => void;
  }>();

  function output(mountId: number): Buffer {
    return Buffer.concat(outputChunks.get(mountId) ?? []);
  }

  function receive(bytes: Uint8Array): void {
    const receivedAt = performance.now();
    const decoded: DownstreamRecord[] = reader.push(bytes);
    for (const record of decoded) {
      if (record.kind === "control") {
        const key = `${record.mountId}:${record.takeId}`;
        controls.set(key, record);
        const waiter = controlWaiters.get(key);
        if (waiter) {
          controlWaiters.delete(key);
          waiter(record);
        }
      } else if (record.kind === "input_receipt") {
        const key = `${record.mountId}:${record.seq}`;
        const event = { record, receivedAt };
        receipts.set(key, event);
        const waiter = receiptWaiters.get(key);
        if (waiter) {
          receiptWaiters.delete(key);
          waiter(event);
        }
      } else if (record.kind === "output") {
        const list = outputChunks.get(record.mountId) ?? [];
        list.push(Buffer.from(record.data));
        outputChunks.set(record.mountId, list);
        const combined = Buffer.concat(list);
        for (const waiter of outputWaiters) {
          if (waiter.mountId === record.mountId && waiter.predicate(combined)) {
            outputWaiters.delete(waiter);
            waiter.resolve(receivedAt);
          }
        }
      }
    }
  }

  return {
    carrierConnectedAt,
    receive,
    send(...upstream) {
      transport.send(encodeTerminalRecords(upstream));
    },
    output,
    waitForControl(mountId, takeId, timeoutMs = 15_000) {
      const key = `${mountId}:${takeId}`;
      const existing = controls.get(key);
      if (existing) return Promise.resolve(existing);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          controlWaiters.delete(key);
          reject(new Error(`Timed out waiting for control receipt (${key}).`));
        }, timeoutMs);
        controlWaiters.set(key, (record) => {
          clearTimeout(timer);
          resolve(record);
        });
      });
    },
    waitForInputReceipt(mountId, seq, timeoutMs = 15_000) {
      const key = `${mountId}:${seq}`;
      const existing = receipts.get(key);
      if (existing) return Promise.resolve(existing);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          receiptWaiters.delete(key);
          reject(new Error(`Timed out waiting for input_receipt (${key}).`));
        }, timeoutMs);
        receiptWaiters.set(key, (event) => {
          clearTimeout(timer);
          resolve(event);
        });
      });
    },
    waitForOutput(mountId, predicate, timeoutMs = 15_000) {
      const current = output(mountId);
      if (predicate(current)) return Promise.resolve(performance.now());
      return new Promise((resolve, reject) => {
        const waiter = {
          mountId,
          predicate,
          resolve(at: number) {
            clearTimeout(timer);
            resolve(at);
          },
        };
        const timer = setTimeout(() => {
          outputWaiters.delete(waiter);
          reject(new Error(`Timed out waiting for terminal output on mount ${mountId}.`));
        }, timeoutMs);
        outputWaiters.add(waiter);
      });
    },
    close: () => transport.close(),
  };
}

/** Open a local loopback records channel with event-driven microtask receipt timing. */
export async function openMeasuredLocalChannel(
  origin: string,
  cookie: string,
): Promise<MeasuredRecordsChannel> {
  const url = new URL(TERMINAL_RECORDS_PATH, origin);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  const socket = new WebSocket(url, {
    protocols: [TERMINAL_RECORDS_PROTOCOL],
    headers: { Cookie: cookie, Origin: origin },
  } as unknown as string[]);
  socket.binaryType = "arraybuffer";
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true });
    socket.addEventListener("error", reject, { once: true });
  });
  const client = createMeasuredClient(
    {
      send: (bytes) => socket.send(new Uint8Array(bytes)),
      close: () => socket.close(),
    },
    performance.now(),
  );
  const closed = new Promise<void>((resolve) => {
    socket.addEventListener("close", () => resolve(), { once: true });
  });
  socket.addEventListener("message", (event) => {
    if (event.data instanceof ArrayBuffer) client.receive(new Uint8Array(event.data));
  });
  return { ...client, closed };
}

/** Open an encrypted Relay records channel with event-driven microtask receipt timing. */
export async function openMeasuredRelayChannel(
  target: EnvironmentTarget,
  device: TestDevice,
  _session?: TestEnvironmentChannel,
): Promise<MeasuredRecordsChannel> {
  // Always open a fresh Secure channel for the trusted device so restarts between scenarios never reuse a closed session.
  const { session, status } = await openTestChannel(target, device);
  if (status.status !== "trusted") {
    session.close();
    throw new Error(`Relay records channel rejected with status ${status.status}.`);
  }
  const stream = session.openStream({
    priority: "interactive-terminal",
    compressible: false,
    metadata: encodeOpenHeader({
      method: METHOD_TERMINAL_RECORDS,
      deadlineMs: 0,
      traceId: "",
    }),
  });
  let sending = Promise.resolve();
  const client = createMeasuredClient(
    {
      send(bytes) {
        sending = sending.then(() => stream.send(new Uint8Array(bytes))).catch(() => undefined);
      },
      close() {
        stream.reset();
        session.close();
      },
    },
    performance.now(),
  );
  const closed = (async () => {
    try {
      for await (const chunk of stream.messages) client.receive(chunk);
    } catch {
      // Tunnel closed or disconnected.
    } finally {
      session.close();
    }
  })();
  return { ...client, closed };
}

/** Take control on `mountId` and measure `count` sequential event-driven input receipts. */
export async function measureInputReceipts(
  channel: MeasuredRecordsChannel,
  mountId: number,
  count: number,
  takeId: number,
  startSeq = 1,
): Promise<{ latenciesMs: number[]; expectedHexAdded: string }> {
  const controlPromise = channel.waitForControl(mountId, takeId);
  channel.send({ kind: "take", mountId, takeId, cols: 80, rows: 24 });
  const control = await controlPromise;
  if (control.take !== "taken") {
    throw new Error(`Expected take control on mount ${mountId}, got ${control.take}.`);
  }

  const alphabet = "abcdefghijklmnopqrstuvwxyz";
  const latenciesMs: number[] = [];
  let expectedHexAdded = "";
  for (let index = 0; index < count; index++) {
    const seq = startSeq + index;
    const ch = alphabet[index % alphabet.length] ?? "a";
    const receiptPromise = channel.waitForInputReceipt(mountId, seq);
    const sentAt = performance.now();
    channel.send({
      kind: "input",
      mountId,
      epoch: control.epoch,
      seq,
      data: Buffer.from(ch, "ascii"),
    });
    const receipt = await receiptPromise;
    if (receipt.record.result !== "accepted") {
      throw new Error(`Input seq ${seq} was not accepted: ${receipt.record.result}.`);
    }
    latenciesMs.push(Math.max(0, receipt.receivedAt - sentAt));
    expectedHexAdded += Buffer.from(ch, "ascii").toString("hex");
  }
  return { latenciesMs, expectedHexAdded };
}

const cliVersionJsonSchema = z.union([
  z.object({ data: z.object({ version: z.string().min(1) }) }),
  z.object({ version: z.string().min(1) }),
]);

async function safeCommandOutput(command: string, args: readonly string[]): Promise<string | null> {
  try {
    const { stdout } = await runExecFile(command, args, { maxBuffer: MIB });
    return stdout.trim() || null;
  } catch {
    // Optional metadata command may be missing or unsupported by an older binary; degrade to null.
    return null;
  }
}

/** Detect whether an executable is the legacy Bun-packaged CLI or the native Rust CLI. */
export async function detectBinaryRuntime(executablePath: string): Promise<"bun" | "rust"> {
  try {
    const buffer = await readFile(executablePath);
    if (/Bun\/(\d+\.\d+\.\d+)/.test(buffer.toString("latin1"))) return "bun";
  } catch {
    // Unreadable path defaults to rust check fallback below.
  }
  return "rust";
}

async function detectEmbeddedBunVersion(executablePath: string): Promise<string | null> {
  try {
    const buffer = await readFile(executablePath);
    const match = /Bun\/(\d+\.\d+\.\d+)/.exec(buffer.toString("latin1"));
    if (match?.[1]) return match[1];
    return null;
  } catch {
    // Fall back to null when binary cannot be read.
    return null;
  }
}

function sanitizeBinaryPath(executablePath: string): string {
  const resolved = resolve(executablePath);
  const repoRoot = resolve(fileURLToPath(new URL("../..", import.meta.url)));
  const rel = relative(repoRoot, resolved);
  if (rel && !rel.startsWith("..") && !rel.startsWith("/")) {
    return rel;
  }
  const home = os.homedir();
  if (home && resolved.startsWith(`${home}/`)) {
    return `~/${resolved.slice(home.length + 1)}`;
  }
  return basename(resolved);
}

async function probeBinaryVersion(
  executablePath: string,
): Promise<{ appVersion: string | null; versionOutput: string | null }> {
  const plain =
    (await safeCommandOutput(executablePath, ["version"])) ??
    (await safeCommandOutput(executablePath, ["--version"]));
  const jsonRaw = await safeCommandOutput(executablePath, ["version", "--json"]);
  if (jsonRaw) {
    try {
      const parsed = cliVersionJsonSchema.safeParse(JSON.parse(jsonRaw));
      if (parsed.success) {
        const version = "data" in parsed.data ? parsed.data.data.version : parsed.data.version;
        return { appVersion: version, versionOutput: plain ?? version };
      }
    } catch {
      // Ignore malformed JSON from older binary version output and fall back to plain text.
    }
  }
  return { appVersion: plain, versionOutput: plain };
}

export async function collectBuildMetadata(
  label: BuildLabel,
  executablePath: string,
): Promise<BuildMetadata> {
  const [executableBytes, bunVersion, version] = await Promise.all([
    readExecutableSizeBytes(executablePath),
    detectEmbeddedBunVersion(executablePath),
    probeBinaryVersion(executablePath),
  ]);
  return {
    label,
    binaryPath: sanitizeBinaryPath(executablePath),
    executableBytes,
    appVersion: version.appVersion,
    bunVersion,
    versionOutput: version.versionOutput,
  };
}

export async function collectEnvironmentMetadata(executablePath: string) {
  const platform = supportedPlatform();
  const commitSha = (await safeCommandOutput("git", ["rev-parse", "--short", "HEAD"])) ?? "unknown";
  const hcBinary = process.env.SIGO_TEST_HC ?? "hc";
  const hcVersion = (await safeCommandOutput(hcBinary, ["--version"])) ?? "unknown";
  const bunVersion = await detectEmbeddedBunVersion(executablePath);
  const cpuModel = os.cpus()[0]?.model ?? "unknown";
  const memoryGiB = Math.max(1, Math.round(os.totalmem() / (1024 * MIB)));
  let appVersion = "0.0.0";
  try {
    const cargoText = await readFile(new URL("../../Cargo.toml", import.meta.url), "utf8");
    const match = /^\s*version\s*=\s*"([^"]+)"/m.exec(cargoText);
    if (match?.[1]) {
      appVersion = match[1];
    }
  } catch {
    // Default version fallback.
  }
  return {
    commitSha,
    appVersion,
    platform,
    osRelease: os.release(),
    arch: os.arch(),
    cpuModel,
    memoryGiB,
    nodeVersion: process.version,
    bunVersion,
    hcVersion,
  };
}

export async function readExecutableSizeBytes(executablePath: string): Promise<number> {
  const info = await stat(executablePath);
  return info.size;
}
