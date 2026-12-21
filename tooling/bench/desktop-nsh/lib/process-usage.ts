// Compiled macOS `proc_pid_rusage` sampler for per-role CPU time, wakeups, footprint, and I/O.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const BENCH_DIR = resolve(import.meta.dirname, "..");
const SOURCE = join(BENCH_DIR, "helpers", "process-usage.c");
const BIN_DIR = resolve(BENCH_DIR, "../../../.scratch/desktop-nsh-bench/bin");

export interface ProcessUsage {
  readonly pid: number;
  readonly userNs: number;
  readonly systemNs: number;
  readonly interruptWakeups: number;
  readonly packageIdleWakeups: number;
  readonly wakeups: number;
  readonly physicalFootprintBytes: number;
  readonly residentBytes: number;
  readonly pageins: number;
  readonly diskReadBytes: number;
  readonly diskWriteBytes: number;
  readonly logicalWrites: number;
}

/** Parse `process-usage` output rows (`pid userNs systemNs interruptWkups pkgIdleWkups footprint resident pageins diskRead diskWrite logicalWrites`). */
export function parseProcessUsageOutput(raw: string): Map<number, ProcessUsage> {
  const result = new Map<number, ProcessUsage>();
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parts = trimmed.split(/\s+/);
    if (parts.length !== 11) continue;
    const values = parts.map((part) => Number(part));
    if (values.some((value) => !Number.isSafeInteger(value) || value < 0)) continue;
    const [
      pid,
      userNs,
      systemNs,
      interruptWakeups,
      packageIdleWakeups,
      footprint,
      resident,
      pageins,
      diskReadBytes,
      diskWriteBytes,
      logicalWrites,
    ] = values as [
      number,
      number,
      number,
      number,
      number,
      number,
      number,
      number,
      number,
      number,
      number,
    ];
    if (pid <= 0) continue;
    result.set(pid, {
      pid,
      userNs,
      systemNs,
      interruptWakeups,
      packageIdleWakeups,
      wakeups: interruptWakeups + packageIdleWakeups,
      physicalFootprintBytes: footprint,
      residentBytes: resident,
      pageins,
      diskReadBytes,
      diskWriteBytes,
      logicalWrites,
    });
  }
  return result;
}

/** Compiles and caches the `process-usage` helper by source hash. */
export function ensureProcessUsageBinary(): string {
  const hash = createHash("sha256").update(readFileSync(SOURCE)).digest("hex").slice(0, 12);
  const binPath = join(BIN_DIR, `process-usage-${hash}`);
  if (!existsSync(binPath)) {
    mkdirSync(BIN_DIR, { recursive: true });
    execFileSync("clang", ["-O2", SOURCE, "-o", binPath], {
      stdio: ["ignore", "pipe", "inherit"],
    });
  }
  return binPath;
}

/** Sample cumulative per-process usage for the given PIDs; inaccessible PIDs are omitted. */
export function sampleProcessUsage(pids: readonly number[]): Map<number, ProcessUsage> {
  const unique = [...new Set(pids.filter((pid) => Number.isSafeInteger(pid) && pid > 0))];
  if (unique.length === 0) return new Map();
  const bin = ensureProcessUsageBinary();
  const raw = execFileSync(bin, unique.map(String), {
    encoding: "utf8",
    maxBuffer: 4 * 1024 * 1024,
    timeout: 5_000,
  });
  return parseProcessUsageOutput(raw);
}
