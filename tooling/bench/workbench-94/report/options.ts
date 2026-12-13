// CLI option parser for the 94-pane desktop benchmark (SIGO-458).
import { resolve } from "node:path";
import { parseArgs } from "node:util";

import { DEFAULT_WORKBENCH_94_SCALE } from "../topology.ts";
import { WORKBENCH_94_WORKLOADS, type Workbench94WorkloadId } from "../workloads.ts";

export const DEFAULT_BENCH_OUT_DIR = resolve(".scratch/workbench-94");

export interface BenchCliOptions {
  readonly mode: "smoke" | "formal";
  readonly ticket: string;
  readonly windowPt: { readonly width: number; readonly height: number };
  readonly workloads: readonly Workbench94WorkloadId[];
  readonly hzSpec: "auto" | readonly number[];
  readonly steadyDurationMs: number;
  readonly cpuSampleIntervalMs: number;
  readonly settleMs: number;
  readonly keyStageSamples: number;
  readonly k2pSamples: number;
  readonly k2pWarmup: number;
  readonly k2pDriver: "window" | "hid";
  readonly skipK2p: boolean;
  /** Idle never-shown panes added after the workloads to measure marginal pane memory (0 skips the phase). */
  readonly marginalPanes: number;
  readonly selectInputSource: string;
  readonly outDir: string;
  readonly jsonOut?: string;
  readonly reportOut?: string;
  readonly compareBaseline?: string;
  readonly comparisonOut?: string;
}

function parseWindowSpec(raw: string): { width: number; height: number } {
  const match = /^(\d+)x(\d+)$/.exec(raw.trim());
  if (!match) {
    throw new Error(`Invalid --window "${raw}". Expected "<width>x<height>" (e.g. 1440x900).`);
  }
  const width = Number(match[1]);
  const height = Number(match[2]);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 600 || height < 400) {
    throw new Error(`Invalid --window "${raw}". Width >= 600 and height >= 400 are required.`);
  }
  return { width, height };
}

function parseHzSpec(raw: string): "auto" | readonly number[] {
  const trimmed = raw.trim().toLowerCase();
  if (trimmed === "auto") return "auto";
  const parts = trimmed
    .split(",")
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
  if (parts.length === 0) {
    throw new Error(
      `Invalid --hz "${raw}". Expected "auto" or comma-separated Hz values (e.g. 120,60).`,
    );
  }
  const numbers = parts.map((p) => Number(p));
  if (numbers.some((n) => !Number.isInteger(n) || n < 30 || n > 360)) {
    throw new Error(
      `Invalid --hz "${raw}". Each refresh rate must be an integer between 30 and 360.`,
    );
  }
  return numbers;
}

function parseWorkloadsSpec(raw: string): readonly Workbench94WorkloadId[] {
  const requested = raw
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  if (requested.length === 0) {
    throw new Error(
      `Invalid --workloads "${raw}". Choose from ${WORKBENCH_94_WORKLOADS.join(",")}.`,
    );
  }
  return requested.map((name) => {
    const found = WORKBENCH_94_WORKLOADS.find((w) => w === name);
    if (!found) {
      throw new Error(
        `Invalid --workloads entry "${name}". Choose from ${WORKBENCH_94_WORKLOADS.join(",")}.`,
      );
    }
    return found;
  });
}

/** Parse CLI flags for both quick `--smoke` verification and formal baseline sampling. */
export function parseBenchCliOptions(argv: readonly string[]): BenchCliOptions {
  const { values } = parseArgs({
    args: [...argv],
    options: {
      smoke: { type: "boolean", default: false },
      ticket: { type: "string", default: "SIGO-458" },
      window: {
        type: "string",
        default: `${DEFAULT_WORKBENCH_94_SCALE.windowPt.width}x${DEFAULT_WORKBENCH_94_SCALE.windowPt.height}`,
      },
      workloads: { type: "string", default: WORKBENCH_94_WORKLOADS.join(",") },
      hz: { type: "string", default: "auto" },
      "steady-ms": { type: "string" },
      "key-stage-samples": { type: "string" },
      "k2p-samples": { type: "string" },
      "k2p-warmup": { type: "string" },
      "k2p-driver": { type: "string", default: "window" },
      "skip-k2p": { type: "boolean", default: false },
      "marginal-panes": { type: "string" },
      "select-input-source": { type: "string", default: "com.apple.keylayout.ABC" },
      out: { type: "string", default: DEFAULT_BENCH_OUT_DIR },
      "json-out": { type: "string" },
      "report-out": { type: "string" },
      "compare-baseline": { type: "string" },
      "comparison-out": { type: "string" },
    },
  });

  const ticket = values.ticket.trim();
  if (ticket.length === 0) {
    throw new Error("Invalid --ticket value; expected non-empty ticket identifier.");
  }

  const smoke = values.smoke;
  const steadyDurationMs = Number(values["steady-ms"] ?? (smoke ? "1200" : "8000"));
  const keyStageSamples = Number(values["key-stage-samples"] ?? (smoke ? "6" : "40"));
  const k2pSamples = Number(values["k2p-samples"] ?? (smoke ? "12" : "40"));
  const k2pWarmup = Number(values["k2p-warmup"] ?? (smoke ? "2" : "3"));

  const marginalPanes = Number(values["marginal-panes"] ?? (smoke ? "0" : "40"));
  if (!Number.isInteger(marginalPanes) || marginalPanes < 0) {
    throw new Error("Invalid --marginal-panes value; expected non-negative integer.");
  }
  if (!Number.isFinite(steadyDurationMs) || steadyDurationMs < 200) {
    throw new Error("Invalid --steady-ms value; expected >= 200.");
  }
  if (!Number.isInteger(keyStageSamples) || keyStageSamples < 0) {
    throw new Error("Invalid --key-stage-samples value; expected non-negative integer.");
  }
  if (!Number.isInteger(k2pSamples) || k2pSamples < 1) {
    throw new Error("Invalid --k2p-samples value; expected positive integer.");
  }
  if (!Number.isInteger(k2pWarmup) || k2pWarmup < 0) {
    throw new Error("Invalid --k2p-warmup value; expected non-negative integer.");
  }
  const rawDriver = values["k2p-driver"];
  if (rawDriver !== "window" && rawDriver !== "hid") {
    throw new Error(`Invalid --k2p-driver "${rawDriver}". Expected "window" or "hid".`);
  }

  return {
    mode: smoke ? "smoke" : "formal",
    ticket,
    windowPt: parseWindowSpec(values.window),
    workloads: parseWorkloadsSpec(values.workloads),
    hzSpec: parseHzSpec(values.hz),
    steadyDurationMs,
    cpuSampleIntervalMs: smoke ? 200 : 250,
    settleMs: smoke ? 1_000 : 2_500,
    keyStageSamples,
    k2pSamples,
    k2pWarmup,
    k2pDriver: rawDriver,
    skipK2p: values["skip-k2p"],
    marginalPanes,
    selectInputSource: values["select-input-source"],
    outDir: resolve(values.out),
    ...(values["json-out"] !== undefined && { jsonOut: resolve(values["json-out"]) }),
    ...(values["report-out"] !== undefined && { reportOut: resolve(values["report-out"]) }),
    ...(values["compare-baseline"] !== undefined && {
      compareBaseline: resolve(values["compare-baseline"]),
    }),
    ...(values["comparison-out"] !== undefined && {
      comparisonOut: resolve(values["comparison-out"]),
    }),
  };
}
