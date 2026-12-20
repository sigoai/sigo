// ADR-0087 quiet-machine guard and own/external CPU + load sampler (SIGO-1058).
// Measurement rule: 1-minute load average must be <= 4.0 before the run. During the run, either
// load stays <= 4.0 or (for multi-pane floods that raise load by themselves) CPU outside the
// app's process tree ({Sigo, sigo-daemon, herdr-core}) stays <= 400%.
import { execFile, execFileSync } from "node:child_process";
import { loadavg } from "node:os";
import { promisify } from "node:util";

import type { CpuBreakdown, QuietMetadata, QuietRuleMode } from "./types.ts";

const execFileAsync = promisify(execFile);

export const DEFAULT_MAX_LOAD = 4.0;
export const DEFAULT_MAX_EXTERNAL_CPU_PCT = 400.0;

export interface PsProcessRow {
  readonly pid: number;
  readonly ppid: number;
  readonly cpuPct: number;
  readonly rssKiB: number;
  readonly comm: string;
}

export interface ProcessTreeRoles {
  readonly appPids: readonly number[];
  readonly daemonPids?: readonly number[];
  readonly corePids?: readonly number[];
}

export interface CpuSplitSnapshot {
  readonly ownCpuPct: number;
  readonly externalCpuPct: number;
  readonly appCpuPct: number;
  readonly daemonCpuPct: number;
  readonly coreCpuPct: number;
  readonly ptyChildrenCpuPct: number;
  readonly windowServerCpuPct: number;
}

export interface QuietSampleTick {
  readonly atMs: number;
  readonly load1: number;
  readonly cpu: CpuSplitSnapshot;
}

export interface QuietEvaluationOptions {
  readonly maxLoadBefore?: number;
  readonly maxLoadDuring?: number;
  readonly maxExternalCpuPct?: number;
  readonly ruleMode?: QuietRuleMode;
}

/** Parse macOS `sysctl -n vm.loadavg` (e.g. `{ 2.41 2.85 3.10 }`) into the 1-minute load average. */
export function parseLoadAvgOutput(raw: string): number {
  const match = /([0-9]+(?:\.[0-9]+)?)/.exec(raw);
  if (!match) {
    throw new Error(`Unable to parse vm.loadavg output: "${raw.trim()}"`);
  }
  const value = Number(match[1]);
  if (!Number.isFinite(value)) {
    throw new Error(`Invalid numeric load average in: "${raw.trim()}"`);
  }
  return value;
}

/** Read current 1-minute system load average (uses `sysctl -n vm.loadavg` on macOS, `os.loadavg()` fallback). */
export function readLoad1(): number {
  if (process.platform === "darwin") {
    try {
      const raw = execFileSync("sysctl", ["-n", "vm.loadavg"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      });
      return parseLoadAvgOutput(raw);
    } catch {
      // Fall through to os.loadavg() if sysctl is unavailable.
    }
  }
  return loadavg()[0] ?? 0;
}

/** Parse `ps -Ao pid=,ppid=,pcpu=,rss=,comm=` output into typed rows. */
export function parsePsProcessTable(raw: string): PsProcessRow[] {
  const rows: PsProcessRow[] = [];
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const match = /^(\d+)\s+(\d+)\s+(\d+(?:\.\d+)?)\s+(\d+)\s+(.*)$/.exec(trimmed);
    if (!match) continue;
    const pid = Number(match[1]);
    const ppid = Number(match[2]);
    const cpuPct = Number(match[3]);
    const rssKiB = Number(match[4]);
    const comm = (match[5] ?? "").trim();
    if (
      !Number.isFinite(pid) ||
      !Number.isFinite(ppid) ||
      !Number.isFinite(cpuPct) ||
      !Number.isFinite(rssKiB)
    ) {
      continue;
    }
    rows.push({ pid, ppid, cpuPct, rssKiB, comm });
  }
  return rows;
}

function classifyAncestorRole(
  pid: number,
  byPid: ReadonlyMap<number, PsProcessRow>,
  appSet: ReadonlySet<number>,
  daemonSet: ReadonlySet<number>,
  coreSet: ReadonlySet<number>,
): "app" | "daemon" | "core" | "pty-child" | "external" {
  if (appSet.has(pid)) return "app";
  if (daemonSet.has(pid)) return "daemon";
  if (coreSet.has(pid)) return "core";

  let cursor = byPid.get(pid)?.ppid ?? 0;
  for (let depth = 0; depth < 64 && cursor > 1; depth += 1) {
    if (appSet.has(cursor)) return "app";
    if (daemonSet.has(cursor)) return "daemon";
    if (coreSet.has(cursor)) return "pty-child";
    const parent = byPid.get(cursor);
    if (!parent || parent.ppid === cursor) break;
    cursor = parent.ppid;
  }
  return "external";
}

/**
 * Partition system CPU across `{Sigo app, Host daemon, herdr-core, PTY children}` (`own`) versus
 * all other processes (`external`), plus track macOS WindowServer separately for diagnostics.
 */
export function computeCpuBreakdown(
  rows: readonly PsProcessRow[],
  roles: ProcessTreeRoles,
): CpuSplitSnapshot {
  const byPid = new Map<number, PsProcessRow>();
  for (const row of rows) {
    byPid.set(row.pid, row);
  }
  const appSet = new Set(roles.appPids.filter((p) => p > 0));
  const daemonSet = new Set((roles.daemonPids ?? []).filter((p) => p > 0));
  const coreSet = new Set((roles.corePids ?? []).filter((p) => p > 0));

  let appCpuPct = 0;
  let daemonCpuPct = 0;
  let coreCpuPct = 0;
  let ptyChildrenCpuPct = 0;
  let externalCpuPct = 0;
  let windowServerCpuPct = 0;

  for (const row of rows) {
    if (row.comm.endsWith("/WindowServer") || row.comm === "WindowServer") {
      windowServerCpuPct += row.cpuPct;
    }
    const role = classifyAncestorRole(row.pid, byPid, appSet, daemonSet, coreSet);
    if (role === "app") appCpuPct += row.cpuPct;
    else if (role === "daemon") daemonCpuPct += row.cpuPct;
    else if (role === "core") coreCpuPct += row.cpuPct;
    else if (role === "pty-child") ptyChildrenCpuPct += row.cpuPct;
    else externalCpuPct += row.cpuPct;
  }

  return {
    ownCpuPct: round1(appCpuPct + daemonCpuPct + coreCpuPct + ptyChildrenCpuPct),
    externalCpuPct: round1(externalCpuPct),
    appCpuPct: round1(appCpuPct),
    daemonCpuPct: round1(daemonCpuPct),
    coreCpuPct: round1(coreCpuPct),
    ptyChildrenCpuPct: round1(ptyChildrenCpuPct),
    windowServerCpuPct: round1(windowServerCpuPct),
  };
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function meanOf(values: readonly number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((acc, v) => acc + v, 0) / values.length;
}

function maxOf(values: readonly number[]): number {
  if (values.length === 0) return 0;
  let max = Number.NEGATIVE_INFINITY;
  for (const v of values) {
    if (v > max) max = v;
  }
  return max;
}

/** Validate quiet-machine metadata against ADR-0087 measurement rules. */
export function evaluateQuietGate(
  meta: Omit<QuietMetadata, "valid" | "violations">,
  options: QuietEvaluationOptions = {},
): { readonly valid: boolean; readonly violations: string[] } {
  const maxLoadBefore = options.maxLoadBefore ?? DEFAULT_MAX_LOAD;
  const maxLoadDuring = options.maxLoadDuring ?? DEFAULT_MAX_LOAD;
  const maxExternalCpuPct = options.maxExternalCpuPct ?? DEFAULT_MAX_EXTERNAL_CPU_PCT;
  const mode = options.ruleMode ?? meta.ruleMode;
  const violations: string[] = [];

  if (meta.loadBefore > maxLoadBefore) {
    violations.push(
      `load_before ${meta.loadBefore.toFixed(2)} exceeded threshold ${maxLoadBefore.toFixed(2)}`,
    );
  }
  if (meta.loadDuringMax > maxLoadDuring) {
    if (mode === "strict") {
      violations.push(
        `load_during max ${meta.loadDuringMax.toFixed(2)} exceeded strict threshold ${maxLoadDuring.toFixed(2)}`,
      );
    } else if (meta.externalCpuMax > maxExternalCpuPct) {
      violations.push(
        `load_during max ${meta.loadDuringMax.toFixed(2)} > ${maxLoadDuring.toFixed(2)} and external_cpu max ${meta.externalCpuMax.toFixed(1)}% exceeded ${maxExternalCpuPct.toFixed(1)}%`,
      );
    }
  }
  return { valid: violations.length === 0, violations };
}

/** Aggregate sampled ticks plus before/after load readings into a QuietMetadata record. */
export function summarizeQuietSamples(params: {
  readonly loadBefore: number;
  readonly loadAfter: number;
  readonly ticks: readonly QuietSampleTick[];
  readonly ruleMode: QuietRuleMode;
  readonly options?: QuietEvaluationOptions;
}): QuietMetadata {
  const loads = params.ticks.map((t) => t.load1);
  const extCpus = params.ticks.map((t) => t.cpu.externalCpuPct);
  const ownCpus = params.ticks.map((t) => t.cpu.ownCpuPct);
  const fallbackLoad = round2((params.loadBefore + params.loadAfter) / 2);

  const cpuBreakdown: CpuBreakdown | undefined =
    params.ticks.length > 0
      ? {
          appMean: round1(meanOf(params.ticks.map((t) => t.cpu.appCpuPct))),
          daemonMean: round1(meanOf(params.ticks.map((t) => t.cpu.daemonCpuPct))),
          coreMean: round1(meanOf(params.ticks.map((t) => t.cpu.coreCpuPct))),
          ptyChildrenMean: round1(meanOf(params.ticks.map((t) => t.cpu.ptyChildrenCpuPct))),
          windowServerMean: round1(meanOf(params.ticks.map((t) => t.cpu.windowServerCpuPct))),
          externalMean: round1(meanOf(extCpus)),
        }
      : undefined;

  const base: Omit<QuietMetadata, "valid" | "violations"> = {
    loadBefore: round2(params.loadBefore),
    loadDuringMean: loads.length > 0 ? round2(meanOf(loads)) : fallbackLoad,
    loadDuringMax:
      loads.length > 0
        ? round2(maxOf(loads))
        : round2(Math.max(params.loadBefore, params.loadAfter)),
    loadAfter: round2(params.loadAfter),
    sampleCount: params.ticks.length,
    externalCpuMean: round1(meanOf(extCpus)),
    externalCpuMax: round1(maxOf(extCpus)),
    ownCpuMean: round1(meanOf(ownCpus)),
    ownCpuMax: round1(maxOf(ownCpus)),
    ...(cpuBreakdown !== undefined && { cpuBreakdown }),
    ruleMode: params.ruleMode,
  };
  const check = evaluateQuietGate(base, params.options);
  return { ...base, ...check };
}

/** Combine multiple child QuietMetadata blocks into one gate-level summary. */
export function mergeQuietMetadata(
  items: readonly QuietMetadata[],
  ruleMode: QuietRuleMode,
): QuietMetadata {
  if (items.length === 0) {
    return {
      loadBefore: 0,
      loadDuringMean: 0,
      loadDuringMax: 0,
      loadAfter: 0,
      sampleCount: 0,
      externalCpuMean: 0,
      externalCpuMax: 0,
      ownCpuMean: 0,
      ownCpuMax: 0,
      ruleMode,
      valid: true,
      violations: [],
    };
  }
  const violations = items.flatMap((i) => i.violations);
  return {
    loadBefore: round2(maxOf(items.map((i) => i.loadBefore))),
    loadDuringMean: round2(meanOf(items.map((i) => i.loadDuringMean))),
    loadDuringMax: round2(maxOf(items.map((i) => i.loadDuringMax))),
    loadAfter: round2(items[items.length - 1]?.loadAfter ?? 0),
    sampleCount: items.reduce((sum, i) => sum + i.sampleCount, 0),
    externalCpuMean: round1(meanOf(items.map((i) => i.externalCpuMean))),
    externalCpuMax: round1(maxOf(items.map((i) => i.externalCpuMax))),
    ownCpuMean: round1(meanOf(items.map((i) => i.ownCpuMean))),
    ownCpuMax: round1(maxOf(items.map((i) => i.ownCpuMax))),
    ruleMode,
    valid: items.every((i) => i.valid),
    violations,
  };
}

export interface WaitQuietOptions {
  readonly maxLoad?: number;
  readonly maxSteps?: number;
  readonly intervalMs?: number;
  readonly skipWait?: boolean;
  readonly dryRun?: boolean;
}

/** Wait until 1-minute load average drops to <= maxLoad, or fail clearly if timeout expires. */
export async function waitForQuietMachine(options: WaitQuietOptions = {}): Promise<number> {
  const maxLoad = options.maxLoad ?? DEFAULT_MAX_LOAD;
  if (options.dryRun) return 0;
  const current = readLoad1();
  if (options.skipWait || current <= maxLoad) {
    return current;
  }
  const maxSteps = options.maxSteps ?? 80;
  const intervalMs = options.intervalMs ?? 15_000;
  for (let step = 1; step <= maxSteps; step += 1) {
    const load = readLoad1();
    if (load <= maxLoad) return load;
    console.error(
      `[quiet-guard] load1=${load.toFixed(2)} > ${maxLoad.toFixed(2)}; waiting (${step}/${maxSteps})...`,
    );
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  const finalLoad = readLoad1();
  throw new Error(
    `Machine did not become quiet after ${maxSteps} polls (load1=${finalLoad.toFixed(2)} > ${maxLoad.toFixed(2)}).`,
  );
}

export interface QuietSamplerHandle {
  updateRoles(next: ProcessTreeRoles): void;
  stop(): Promise<QuietMetadata>;
}

/** Start periodic load1 + own/external CPU sampling for a single benchmark run. */
export function startQuietSampler(params: {
  readonly roles: ProcessTreeRoles;
  readonly ruleMode: QuietRuleMode;
  readonly intervalMs?: number;
  readonly initialLoadBefore?: number;
  readonly options?: QuietEvaluationOptions;
}): QuietSamplerHandle {
  const loadBefore = params.initialLoadBefore ?? readLoad1();
  const startedAt = Date.now();
  const ticks: QuietSampleTick[] = [];
  let roles = params.roles;
  let stopped = false;
  let inFlight: Promise<void> | undefined;

  const sampleOnce = async () => {
    const { stdout } = await execFileAsync("ps", ["-Ao", "pid=,ppid=,pcpu=,rss=,comm="], {
      encoding: "utf8",
      maxBuffer: 8 * 1024 * 1024,
      timeout: 5_000,
    });
    const rows = parsePsProcessTable(stdout);
    ticks.push({
      atMs: Date.now() - startedAt,
      load1: readLoad1(),
      cpu: computeCpuBreakdown(rows, roles),
    });
  };

  const tick = () => {
    if (stopped || inFlight) return;
    inFlight = sampleOnce()
      .catch(() => {
        // Ignore transient ps read errors during process exit.
      })
      .finally(() => {
        inFlight = undefined;
      });
  };

  tick();
  const timer = setInterval(tick, params.intervalMs ?? 1_000);

  return {
    updateRoles(next: ProcessTreeRoles) {
      roles = next;
    },
    async stop(): Promise<QuietMetadata> {
      stopped = true;
      clearInterval(timer);
      if (inFlight) await inFlight;
      if (ticks.length === 0) {
        await sampleOnce().catch(() => {
          // Best-effort final sample; loadBefore/loadAfter still anchor the window.
        });
      }
      const loadAfter = readLoad1();
      return summarizeQuietSamples({
        loadBefore,
        loadAfter,
        ticks,
        ruleMode: params.ruleMode,
        ...(params.options !== undefined && { options: params.options }),
      });
    },
  };
}
