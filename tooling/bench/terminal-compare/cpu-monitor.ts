// Periodic process-tree CPU sampler (SIGO-318): invokes ps at fixed intervals during benchmark measurement to collect target process-tree CPU usage.
import { execFile } from "node:child_process";
import { promisify } from "node:util";

import {
  parsePsOutput,
  summarizeCpuSamples,
  sumProcessTreeCpu,
  type CpuSummary,
  type TreeCpuSnapshot,
} from "./cpu-stats.ts";

const execFileAsync = promisify(execFile);

export interface CpuSamplePoint extends TreeCpuSnapshot {
  readonly atMs: number;
}

export interface CpuMonitorReport {
  readonly rootPid: number;
  readonly intervalMs: number;
  readonly samples: readonly CpuSamplePoint[];
  readonly root: CpuSummary;
  readonly total: CpuSummary;
  readonly renderer: CpuSummary;
  readonly gpu: CpuSummary;
}

export interface CpuMonitorHandle {
  stop(): Promise<CpuMonitorReport>;
}

async function sampleOnce(rootPid: number): Promise<TreeCpuSnapshot> {
  const { stdout } = await execFileAsync("ps", ["-axo", "pid=,ppid=,pcpu=,command="], {
    encoding: "utf8",
    maxBuffer: 4 * 1024 * 1024,
  });
  return sumProcessTreeCpu(parsePsOutput(stdout), rootPid);
}

/** Start background CPU sampling and return a stop() handle to retrieve the raw sample sequence and peak/mean summary. */
export function startCpuMonitor(rootPid: number, intervalMs = 200): CpuMonitorHandle {
  const samples: CpuSamplePoint[] = [];
  const startAt = Date.now();
  let stopped = false;
  let inFlight: Promise<void> | undefined;

  const tick = () => {
    if (stopped || inFlight) return;
    inFlight = sampleOnce(rootPid)
      .then((snap) => {
        if (!stopped) samples.push({ ...snap, atMs: Date.now() - startAt });
      })
      .catch(() => {
        // Skip a single failed sample to avoid interrupting the main measurement flow.
      })
      .finally(() => {
        inFlight = undefined;
      });
  };

  tick();
  const timer = setInterval(tick, intervalMs);

  return {
    async stop(): Promise<CpuMonitorReport> {
      stopped = true;
      clearInterval(timer);
      if (inFlight) await inFlight;
      if (samples.length === 0) {
        const fallback = await sampleOnce(rootPid).catch(() => ({
          rootCpu: 0,
          totalCpu: 0,
          rendererCpu: 0,
          gpuCpu: 0,
          processCount: 0,
        }));
        samples.push({ ...fallback, atMs: Date.now() - startAt });
      }
      return {
        rootPid,
        intervalMs,
        samples,
        root: summarizeCpuSamples(samples.map((s) => s.rootCpu)),
        total: summarizeCpuSamples(samples.map((s) => s.totalCpu)),
        renderer: summarizeCpuSamples(samples.map((s) => s.rendererCpu)),
        gpu: summarizeCpuSamples(samples.map((s) => s.gpuCpu)),
      };
    },
  };
}
