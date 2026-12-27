// Pure CLI argument parser and usage helper for `tooling/bench/desktop-nsh/run.mjs`.
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

import { IDLE_SCENARIO_IDS } from "./idle-thresholds.ts";
import { idleScenarioIdSchema, type IdleScenarioId } from "./idle-types.ts";
import { REPO_ROOT, resolvePackagedAppPath, type AppBuildMode } from "./product-env.ts";
import { DEFAULT_MAX_LOAD } from "./quiet-guard.ts";
import { gateIdSchema, type GateId } from "./types.ts";

export const ALL_GATES: readonly GateId[] = [
  "gate1",
  "gate2-startup",
  "gate2-throughput",
  "gate5",
  "gate7",
  "gate8",
  "gate9",
  "gate10-idle-recovery",
];

export interface ParsedCliOptions {
  readonly help: boolean;
  readonly dryRun: boolean;
  readonly gates: readonly GateId[];
  readonly outDir: string;
  readonly appBundlePath: string;
  readonly appMode: AppBuildMode;
  readonly daemonBin?: string;
  readonly samples?: number;
  readonly warmup: number;
  readonly startupTrials: number;
  readonly dp088: boolean;
  readonly includeFifo: boolean;
  readonly includeGhostty: boolean;
  readonly includeWebSurface: boolean;
  readonly unfocusedFpsCap?: number;
  readonly maxLoad: number;
  readonly skipQuietWait: boolean;
  readonly noDisplayLock: boolean;
  readonly reportOnlyDir?: string;
  readonly steadyDurationSec: number;
  readonly recoveryDurationSec: number;
  readonly steadyWarmupSec: number;
  readonly scenarios: readonly IdleScenarioId[];
  readonly candidateCommit?: string;
  readonly packageDigest?: string;
  readonly packageArchivePath?: string;
  readonly packageVersion?: string;
  readonly signedPackageAppPath?: string;
  readonly signedPackageManifestPath?: string;
}

export function usageText(): string {
  return [
    "Sigo NSH Desktop Performance Gate Harness (ADR-0087 / SIGO-1058)",
    "",
    "Usage:",
    "  node tooling/bench/desktop-nsh/run.mjs [options]",
    "",
    "Options:",
    "  --gates <list|all>      Comma-separated gates: gate1, gate2, gate2-startup, gate2-throughput,",
    "                          gate5, gate7, gate8, gate9, gate10, or all (default: all)",
    "  --out <dir>             Output directory for raw evidence, summary.json, and REPORT.md",
    "  --app <path>            Explicit path to packaged Sigo.app (defaults to apps/desktop/.nsh/out/<mode>/Sigo.app)",
    "  --mode <mode>           Build mode: automation | release (default: automation)",
    "  --daemon-bin <path>     Explicit path to compiled Rust sigo Host daemon binary",
    "  --samples <n>           Key-to-pixel samples for Gate 1 & Gate 7 (default: 120, or 200 with --dp088)",
    "  --warmup <n>            Key-to-pixel warmup strokes (default: 5)",
    "  --startup-trials <n>    Warm launches measured by Gate 2 startup (default: 3)",
    "  --dp088                 Run Gate 1 with 200 keys to satisfy DP-088 key-latency parity",
    "  --include-fifo          Also run FIFO present mode alongside Immediate in Gate 1 & Gate 8c",
    "  --no-ghostty            Skip Ghostty reference runs in Gate 1",
    "  --include-web-surface   Mark Gate 5 run as including an active sigo.webview Web surface (SIGO-1062)",
    "  --unfocused-fps-cap <n> Force Gate 9 unfocused pane FPS cap diagnostic pass (SIGO-1058 AC #3)",
    `  --max-load <n>          Quiet-machine 1-minute load threshold (default: ${DEFAULT_MAX_LOAD.toFixed(1)})`,
    "  --skip-quiet-wait       Do not sleep waiting for load1 <= max-load (still records & validates load)",
    "  --no-display-lock       Skip tooling/accept/device-lock.sh --display (use only if caller holds lock)",
    "  --report-only <dir>     Re-aggregate existing gate*.json files in <dir> into summary.json and REPORT.md",
    "  --steady-duration <sec> Gate 10 window of the four idle scenarios (default: 300)",
    "  --recovery-duration <sec> Gate 10 window of the six recovery scenarios (default: 60)",
    "  --steady-warmup <sec>   Gate 10 warm-up settle before steady measurement (default: 15)",
    "  --scenarios <list|all>  Gate 10 scenarios: all or comma-separated scenario ids (default: all)",
    "  --candidate-commit <sha> Bind Gate 10 evidence to a full 40-character commit SHA",
    "  --package-digest <sha256> Bind Gate 10 evidence to a 64-character package SHA-256 digest",
    "  --package-archive <path> Hash a release package archive for candidate digest binding",
    "  --package-version <ver> Verify/bind the packaged app version (e.g. 0.1.27)",
    "  --signed-package-app <dir> Extracted signed release Sigo.app bound alongside the automation app",
    "  --signed-package-manifest <file> Verified release-manifest.json for the signed release archive",
    "  --dry-run               Validate options and print execution plan without launching apps or benchmarks",
    "  -h, --help              Show this help text",
    "",
  ].join("\n");
}

/** Expand comma-separated gate aliases (`all`, `gate2`) into canonical GateId list. */
export function expandGateSelection(raw: string): GateId[] {
  const tokens = raw
    .split(",")
    .map((t) => t.trim().toLowerCase())
    .filter((t) => t.length > 0);
  if (tokens.length === 0 || tokens.includes("all")) {
    return [...ALL_GATES];
  }
  const out: GateId[] = [];
  for (const token of tokens) {
    if (token === "gate2") {
      for (const g of ["gate2-startup", "gate2-throughput"] as const) {
        if (!out.includes(g)) out.push(g);
      }
      continue;
    }
    if (token === "gate10" || token === "idle-recovery") {
      const gate: GateId = "gate10-idle-recovery";
      if (!out.includes(gate)) out.push(gate);
      continue;
    }
    const parsed = gateIdSchema.safeParse(token);
    if (!parsed.success) {
      throw new Error(
        `Unknown gate "${token}". Expected one of: all, gate2, gate10, ${ALL_GATES.join(", ")}.`,
      );
    }
    if (!out.includes(parsed.data)) out.push(parsed.data);
  }
  return out;
}

export function parseCliArgs(argv: readonly string[]): ParsedCliOptions {
  const { values } = parseArgs({
    args: [...argv],
    strict: true,
    options: {
      help: { type: "boolean", short: "h", default: false },
      "dry-run": { type: "boolean", default: false },
      gates: { type: "string", default: "all" },
      out: { type: "string" },
      app: { type: "string" },
      mode: { type: "string", default: "automation" },
      "daemon-bin": { type: "string" },
      samples: { type: "string" },
      warmup: { type: "string", default: "5" },
      "startup-trials": { type: "string", default: "3" },
      dp088: { type: "boolean", default: false },
      "include-fifo": { type: "boolean", default: false },
      "no-ghostty": { type: "boolean", default: false },
      "include-web-surface": { type: "boolean", default: false },
      "unfocused-fps-cap": { type: "string" },
      "max-load": { type: "string", default: String(DEFAULT_MAX_LOAD) },
      "skip-quiet-wait": { type: "boolean", default: false },
      "no-display-lock": { type: "boolean", default: false },
      "report-only": { type: "string" },
      "steady-duration": { type: "string", default: "300" },
      "recovery-duration": { type: "string", default: "60" },
      "steady-warmup": { type: "string", default: "15" },
      scenarios: { type: "string", default: "all" },
      "candidate-commit": { type: "string" },
      "package-digest": { type: "string" },
      "package-archive": { type: "string" },
      "package-version": { type: "string" },
      "signed-package-app": { type: "string" },
      "signed-package-manifest": { type: "string" },
    },
  });

  if (values.mode !== "release" && values.mode !== "automation") {
    throw new Error(`--mode must be "release" or "automation", got "${values.mode}".`);
  }
  const appMode: AppBuildMode = values.mode;
  const maxLoad = Number(values["max-load"]);
  const warmup = Number(values.warmup);
  const samples = values.samples !== undefined ? Number(values.samples) : undefined;
  const unfocusedFpsCap =
    values["unfocused-fps-cap"] !== undefined ? Number(values["unfocused-fps-cap"]) : undefined;

  if (!Number.isFinite(maxLoad) || maxLoad <= 0) {
    throw new Error(`--max-load must be a positive number, got "${values["max-load"]}".`);
  }
  if (!Number.isInteger(warmup) || warmup < 0) {
    throw new Error(`--warmup must be a non-negative integer, got "${values.warmup}".`);
  }
  const startupTrials = Number(values["startup-trials"]);
  if (!Number.isInteger(startupTrials) || startupTrials <= 0) {
    throw new Error(
      `--startup-trials must be a positive integer, got "${values["startup-trials"]}".`,
    );
  }
  if (samples !== undefined && (!Number.isInteger(samples) || samples <= 0)) {
    throw new Error(`--samples must be a positive integer, got "${String(values.samples)}".`);
  }
  if (
    unfocusedFpsCap !== undefined &&
    (!Number.isFinite(unfocusedFpsCap) || unfocusedFpsCap <= 0)
  ) {
    throw new Error(
      `--unfocused-fps-cap must be a positive number, got "${String(values["unfocused-fps-cap"])}".`,
    );
  }

  const stamp = new Date().toISOString().replaceAll(/[:.]/g, "-");
  const outDir = resolve(
    values.out ?? join(REPO_ROOT, ".scratch/desktop-nsh-bench", `run-${stamp}`),
  );
  const appBundlePath = resolvePackagedAppPath(appMode, values.app);
  const steadyDurationSec = Number(values["steady-duration"]);
  const recoveryDurationSec = Number(values["recovery-duration"]);
  const steadyWarmupSec = Number(values["steady-warmup"]);
  if (!Number.isFinite(steadyDurationSec) || steadyDurationSec <= 0) {
    throw new Error(
      `--steady-duration must be a positive number of seconds, got "${values["steady-duration"]}".`,
    );
  }
  if (!Number.isFinite(recoveryDurationSec) || recoveryDurationSec <= 0) {
    throw new Error(
      `--recovery-duration must be a positive number of seconds, got "${values["recovery-duration"]}".`,
    );
  }
  if (!Number.isFinite(steadyWarmupSec) || steadyWarmupSec < 0) {
    throw new Error(
      `--steady-warmup must be a non-negative number of seconds, got "${values["steady-warmup"]}".`,
    );
  }
  const scenarioTokens = values.scenarios
    .split(",")
    .map((token) => token.trim())
    .filter((token) => token.length > 0);
  let scenarios: IdleScenarioId[];
  if (scenarioTokens.length === 0 || scenarioTokens.includes("all")) {
    scenarios = [...IDLE_SCENARIO_IDS];
  } else {
    scenarios = [];
    for (const token of scenarioTokens) {
      const parsed = idleScenarioIdSchema.safeParse(token);
      if (!parsed.success) {
        throw new Error(
          `Unknown scenario "${token}". Expected one of: all, ${IDLE_SCENARIO_IDS.join(", ")}.`,
        );
      }
      if (!scenarios.includes(parsed.data)) scenarios.push(parsed.data);
    }
  }
  const candidateCommit = values["candidate-commit"]?.trim();
  if (candidateCommit !== undefined && !/^[0-9a-fA-F]{40}$/.test(candidateCommit)) {
    throw new Error(
      `--candidate-commit must be a full 40-character Git commit SHA, got "${values["candidate-commit"]}".`,
    );
  }
  const packageDigest = values["package-digest"]?.trim();
  if (packageDigest !== undefined && !/^[0-9a-fA-F]{64}$/.test(packageDigest)) {
    throw new Error(
      `--package-digest must be a 64-character SHA-256 hex digest, got "${values["package-digest"]}".`,
    );
  }
  const packageArchivePath =
    values["package-archive"] !== undefined ? resolve(values["package-archive"]) : undefined;
  const packageVersion = values["package-version"]?.trim();
  const signedPackageAppPath =
    values["signed-package-app"] !== undefined ? resolve(values["signed-package-app"]) : undefined;
  const signedPackageManifestPath =
    values["signed-package-manifest"] !== undefined
      ? resolve(values["signed-package-manifest"])
      : undefined;
  if ((signedPackageAppPath === undefined) !== (signedPackageManifestPath === undefined)) {
    throw new Error(
      "--signed-package-app and --signed-package-manifest must be provided together.",
    );
  }

  return {
    help: values.help,
    dryRun: values["dry-run"],
    gates: expandGateSelection(values.gates),
    outDir,
    appBundlePath,
    appMode,
    ...(values["daemon-bin"] !== undefined && { daemonBin: resolve(values["daemon-bin"]) }),
    ...(samples !== undefined && { samples }),
    warmup,
    startupTrials,
    dp088: values.dp088,
    includeFifo: values["include-fifo"],
    includeGhostty: !values["no-ghostty"],
    includeWebSurface: values["include-web-surface"],
    ...(unfocusedFpsCap !== undefined && { unfocusedFpsCap }),
    maxLoad,
    skipQuietWait: values["skip-quiet-wait"],
    noDisplayLock: values["no-display-lock"],
    ...(values["report-only"] !== undefined && { reportOnlyDir: resolve(values["report-only"]) }),
    steadyDurationSec,
    recoveryDurationSec,
    steadyWarmupSec,
    scenarios,
    ...(candidateCommit !== undefined && { candidateCommit }),
    ...(packageDigest !== undefined && { packageDigest }),
    ...(packageArchivePath !== undefined && { packageArchivePath }),
    ...(packageVersion !== undefined && { packageVersion }),
    ...(signedPackageAppPath !== undefined && { signedPackageAppPath }),
    ...(signedPackageManifestPath !== undefined && { signedPackageManifestPath }),
  };
}
