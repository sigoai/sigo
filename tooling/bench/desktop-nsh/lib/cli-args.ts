// Pure CLI argument parser and usage helper for `tooling/bench/desktop-nsh/run.mjs`.
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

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
  readonly dp088: boolean;
  readonly includeFifo: boolean;
  readonly includeGhostty: boolean;
  readonly compareElectron: boolean;
  readonly includeWebSurface: boolean;
  readonly unfocusedFpsCap?: number;
  readonly maxLoad: number;
  readonly skipQuietWait: boolean;
  readonly noDisplayLock: boolean;
  readonly reportOnlyDir?: string;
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
    "                          gate5, gate7, gate8, gate9, or all (default: all)",
    "  --out <dir>             Output directory for raw evidence, summary.json, and REPORT.md",
    "  --app <path>            Explicit path to packaged Sigo.app (defaults to apps/desktop/.nsh/out/<mode>/Sigo.app)",
    "  --mode <mode>           Build mode: automation | release (default: automation)",
    "  --daemon-bin <path>     Explicit path to compiled Rust sigo Host daemon binary",
    "  --samples <n>           Key-to-pixel samples for Gate 1 & Gate 7 (default: 120, or 200 with --dp088)",
    "  --warmup <n>            Key-to-pixel warmup strokes (default: 5)",
    "  --dp088                 Run Gate 1 with 200 keys to satisfy DP-088 key-latency parity",
    "  --include-fifo          Also run FIFO present mode alongside Immediate in Gate 1 & Gate 8c",
    "  --no-ghostty            Skip Ghostty reference runs in Gate 1",
    "  --no-electron           Skip apps/desktop-electron comparisons in Gate 5 & Gate 9",
    "  --include-web-surface   Mark Gate 5 run as including an active sigo.webview Web surface (SIGO-1062)",
    "  --unfocused-fps-cap <n> Force Gate 9 unfocused pane FPS cap diagnostic pass (SIGO-1058 AC #3)",
    `  --max-load <n>          Quiet-machine 1-minute load threshold (default: ${DEFAULT_MAX_LOAD.toFixed(1)})`,
    "  --skip-quiet-wait       Do not sleep waiting for load1 <= max-load (still records & validates load)",
    "  --no-display-lock       Skip tooling/accept/device-lock.sh --display (use only if caller holds lock)",
    "  --report-only <dir>     Re-aggregate existing gate*.json files in <dir> into summary.json and REPORT.md",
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
    const parsed = gateIdSchema.safeParse(token);
    if (!parsed.success) {
      throw new Error(
        `Unknown gate "${token}". Expected one of: all, gate2, ${ALL_GATES.join(", ")}.`,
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
      dp088: { type: "boolean", default: false },
      "include-fifo": { type: "boolean", default: false },
      "no-ghostty": { type: "boolean", default: false },
      "no-electron": { type: "boolean", default: false },
      "include-web-surface": { type: "boolean", default: false },
      "unfocused-fps-cap": { type: "string" },
      "max-load": { type: "string", default: String(DEFAULT_MAX_LOAD) },
      "skip-quiet-wait": { type: "boolean", default: false },
      "no-display-lock": { type: "boolean", default: false },
      "report-only": { type: "string" },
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
    dp088: values.dp088,
    includeFifo: values["include-fifo"],
    includeGhostty: !values["no-ghostty"],
    compareElectron: !values["no-electron"],
    includeWebSurface: values["include-web-surface"],
    ...(unfocusedFpsCap !== undefined && { unfocusedFpsCap }),
    maxLoad,
    skipQuietWait: values["skip-quiet-wait"],
    noDisplayLock: values["no-display-lock"],
    ...(values["report-only"] !== undefined && { reportOnlyDir: resolve(values["report-only"]) }),
  };
}
