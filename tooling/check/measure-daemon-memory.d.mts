import type { PrimaryMemoryMetric } from "../bench/host-daemon-memory-metrics.ts";

export interface RustMemoryBudgets {
  readonly idleMiB: number;
  readonly perIdleTerminalKiB: number;
  readonly perSustainedTerminalKiB: number;
  readonly peakMiB: number;
}

export declare const RUST_MEMORY_BUDGETS: Readonly<RustMemoryBudgets>;

export interface RustMemoryBudgetCheck {
  readonly id: "idle" | "per_idle_terminal" | "per_sustained_terminal" | "peak";
  readonly label: string;
  readonly actual: number;
  readonly budget: number;
  readonly unit: "MiB" | "KiB";
  readonly passed: boolean;
}

export interface RustMemoryBudgetEvaluation {
  readonly passed: boolean;
  readonly checks: readonly RustMemoryBudgetCheck[];
}

export interface RustDaemonMemoryReport {
  readonly schemaVersion: 1;
  readonly generatedAt: string;
  readonly platform: "darwin" | "linux";
  readonly arch: string;
  readonly primaryMetric: PrimaryMemoryMetric;
  readonly binaryPath: string;
  readonly executableBytes: number;
  readonly appVersion: string | null;
  readonly hcVersion: string | null;
  readonly idle: {
    readonly processes: number;
    readonly primaryMiB: number;
    readonly rssMiB: number;
  };
  readonly attachedIdle?: {
    readonly terminalCount: number;
    readonly primaryMiB: number;
    readonly rssMiB: number;
    readonly perTerminalKiB: number;
  };
  readonly sustainedOutput?: {
    readonly terminalCount: number;
    readonly floodRateBytesPerSec: number;
    readonly loadedPrimaryMiB: number;
    readonly loadedRssMiB: number;
    readonly peakPrimaryMiB: number;
    readonly peakRssMiB: number;
    readonly perTerminalKiB: number;
    readonly roundsPerTerminalKiB: readonly number[];
  };
  readonly evaluation: RustMemoryBudgetEvaluation;
}

export interface RunRustDaemonMemoryBenchmarkOptions {
  readonly executablePath: string;
  readonly hcBinary?: string;
  readonly idleTerminalCount?: number;
  readonly floodTerminalCount?: number;
  readonly floodRateBytesPerSec?: number;
  readonly sustainedDurationMs?: number;
  /** Fresh-daemon rounds whose median is gated; must be odd. */
  readonly sustainedRounds?: number;
}

export interface SustainedRound {
  readonly loadedPrimaryMiB: number;
  readonly loadedRssMiB: number;
  readonly peakPrimaryMiB: number;
  readonly peakRssMiB: number;
  readonly perTerminalKiB: number;
}

export declare function summarizeSustainedRounds(
  rounds: readonly SustainedRound[],
): SustainedRound & { readonly roundsPerTerminalKiB: readonly number[] };

export declare function evaluateRustMemoryBudgets(
  measurement: {
    readonly idlePrimaryMiB: number;
    readonly perIdleTerminalKiB?: number | null;
    readonly perSustainedTerminalKiB?: number | null;
    readonly peakPrimaryMiB?: number | null;
  },
  budgets?: RustMemoryBudgets,
): RustMemoryBudgetEvaluation;

export declare function formatRustMemoryBenchmarkMarkdown(report: RustDaemonMemoryReport): string;

export declare function runRustDaemonMemoryBenchmark(
  options: RunRustDaemonMemoryBenchmarkOptions,
): Promise<RustDaemonMemoryReport>;
