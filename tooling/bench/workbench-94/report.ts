// CLI option parser, multi-display / single-display refresh target resolver, Zod report schema,
// and Markdown summary formatter for the 94-pane desktop benchmark (SIGO-458).
import { resolve } from "node:path";
import { parseArgs } from "node:util";

import { z } from "zod";

import { DEFAULT_WORKBENCH_94_SCALE } from "./topology.ts";
import { WORKBENCH_94_WORKLOADS, type Workbench94WorkloadId } from "./workloads.ts";

export const DEFAULT_BENCH_OUT_DIR = resolve(".scratch/workbench-94");

export const connectedDisplaySchema = z.object({
  name: z.string(),
  refreshHz: z.number().positive(),
  scaleFactor: z.number().positive(),
  x: z.number(),
  y: z.number(),
  width: z.number().positive(),
  height: z.number().positive(),
});

export type ConnectedDisplayInfo = z.infer<typeof connectedDisplaySchema>;

export interface RefreshTarget {
  readonly requestedHz: number;
  readonly display: ConnectedDisplayInfo;
  readonly matched: boolean;
}

export interface RefreshPlan {
  readonly retinaDisplay: ConnectedDisplayInfo;
  readonly k2pTargets: readonly RefreshTarget[];
}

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

function matchesHzBand(displayHz: number, targetHz: number): boolean {
  return Math.abs(displayHz - targetHz) <= 6;
}

/**
 * Pick the 2x Retina primary display for steady-state 94-pane measurement and resolve `key-to-pixel`
 * refresh targets across multi-display (`120Hz` + `60Hz`) or single-display (`--hz <rate>`) hosts.
 */
export function resolveRefreshTargets(
  displays: readonly ConnectedDisplayInfo[],
  hzSpec: "auto" | readonly number[],
): RefreshPlan {
  const first = displays[0];
  if (!first) {
    throw new Error("No connected displays reported by macOS display probe.");
  }
  const retinaDisplay =
    displays.find((d) => d.scaleFactor >= 2 && d.refreshHz >= 115) ??
    displays.find((d) => d.scaleFactor >= 2) ??
    first;

  if (hzSpec === "auto") {
    const candidates: RefreshTarget[] = [];
    for (const targetHz of [120, 60] as const) {
      const match = displays.find((d) => matchesHzBand(d.refreshHz, targetHz));
      if (match) {
        candidates.push({ requestedHz: targetHz, display: match, matched: true });
      }
    }
    if (candidates.length === 0) {
      candidates.push({
        requestedHz: retinaDisplay.refreshHz,
        display: retinaDisplay,
        matched: true,
      });
    }
    return { retinaDisplay, k2pTargets: candidates };
  }

  const k2pTargets: RefreshTarget[] = hzSpec.map((requestedHz) => {
    const match = displays.find((d) => matchesHzBand(d.refreshHz, requestedHz));
    if (match) {
      return { requestedHz, display: match, matched: true };
    }
    return { requestedHz, display: retinaDisplay, matched: false };
  });

  return { retinaDisplay, k2pTargets };
}

const cpuSummarySchema = z.object({
  n: z.number().int().positive(),
  mean: z.number().nonnegative(),
  peak: z.number().nonnegative(),
  min: z.number().nonnegative(),
});

const latencySummarySchema = z.object({
  n: z.number().int().positive(),
  min: z.number().nonnegative(),
  max: z.number().nonnegative(),
  mean: z.number().nonnegative(),
  p50: z.number().nonnegative(),
  p95: z.number().nonnegative(),
  p99: z.number().nonnegative(),
});

const singleProcessResourceSchema = z.object({
  pid: z.number().int().positive(),
  cpu: cpuSummarySchema,
  rssMeanMiB: z.number().nonnegative(),
  rssPeakMiB: z.number().nonnegative(),
  physicalFootprintBytes: z.number().nonnegative(),
  physicalFootprintPeakBytes: z.number().nonnegative(),
  physicalFootprintMiB: z.number().nonnegative(),
  physicalFootprintPeakMiB: z.number().nonnegative(),
});

const totalClientResourceSchema = singleProcessResourceSchema.omit({ pid: true });

export const k2pDriverSchema = z.enum(["window", "hid"]);
export type K2pDriver = z.infer<typeof k2pDriverSchema>;

export const k2pTierResultSchema = z.object({
  driver: k2pDriverSchema.optional(),
  requestedHz: z.number().positive(),
  actualDisplayHz: z.number().positive(),
  display: z.string(),
  matchedPhysicalDisplay: z.boolean(),
  hits: z.number().int().nonnegative(),
  misses: z.number().int().nonnegative(),
  unstable: z.number().int().nonnegative(),
  p50Ms: z.number().nonnegative().nullable(),
  p95Ms: z.number().nonnegative().nullable(),
  p99Ms: z.number().nonnegative().nullable(),
  meanMs: z.number().nonnegative().nullable(),
  minMs: z.number().nonnegative().nullable(),
  maxMs: z.number().nonnegative().nullable(),
});

export type K2pTierResult = z.infer<typeof k2pTierResultSchema>;

export const workloadMeasurementSchema = z.object({
  id: z.enum(WORKBENCH_94_WORKLOADS),
  steadyDurationMs: z.number().positive(),
  effectiveRates: z.object({
    durationSec: z.number().positive(),
    neighborFramesDelta: z.number().int().nonnegative(),
    neighborBytesDelta: z.number().int().nonnegative(),
    neighborFramesPerSec: z.number().nonnegative(),
    neighborBytesPerSec: z.number().nonnegative(),
    neighborMiBPerSec: z.number().nonnegative(),
    agentTitleEventsDelta: z.number().int().nonnegative(),
    agentTitleEventsPerSec: z.number().nonnegative(),
  }),
  processes: z.object({
    sampleCount: z.number().int().positive(),
    main: singleProcessResourceSchema,
    renderer: singleProcessResourceSchema,
    gpu: singleProcessResourceSchema,
    // Preserve the Host daemon field name in the saved benchmark format.
    companion: singleProcessResourceSchema,
    totalClient: totalClientResourceSchema,
  }),
  unixSockets: z.object({
    companionToCoreSockets: z.number().int().nonnegative(),
    companionTotalUnixSockets: z.number().int().nonnegative(),
    coreBoundOrAcceptedSockets: z.number().int().nonnegative(),
  }),
  panelCommits: z.object({
    totalCommitsDelta: z.number().int().nonnegative(),
    commitsPerSec: z.number().nonnegative(),
    distinctPanelsCommitted: z.number().int().nonnegative(),
    maxSinglePanelCommitsDelta: z.number().int().nonnegative(),
  }),
  stage: z.object({
    durationMs: z.number().positive(),
    submitCount: z.number().int().nonnegative(),
    submitsPerSec: z.number().nonnegative(),
    submitCallCpuMs: latencySummarySchema.nullable(),
    gpuWorkMs: latencySummarySchema.nullable(),
    longTasks: z.object({
      count: z.number().int().nonnegative(),
      over50MsCount: z.number().int().nonnegative(),
      totalMs: z.number().nonnegative(),
      maxMs: z.number().nonnegative(),
      p95Ms: z.number().nonnegative(),
    }),
    raf: z.object({
      summaryMs: latencySummarySchema.nullable(),
      longFramesOver16: z.number().int().nonnegative(),
      longFramesOver33: z.number().int().nonnegative(),
    }),
  }),
  keyStages: z.object({
    samplesAttempted: z.number().int().nonnegative(),
    samplesHit: z.number().int().nonnegative(),
    keydownToGpuSubmitMs: latencySummarySchema.nullable(),
    keydownToGpuDoneMs: latencySummarySchema.nullable(),
    keydownToNextRafMs: latencySummarySchema.nullable(),
  }),
  keyToPixel: z.array(k2pTierResultSchema),
  /** Open `terminal.attach` channels through the counting proxy at the end of the steady window (SIGO-531). */
  attach: z
    .object({
      channels: z.number().int().nonnegative(),
      observe: z.number().int().nonnegative(),
      active: z.number().int().nonnegative(),
      terminals: z.number().int().nonnegative(),
      duplicated: z.number().int().nonnegative(),
      opened: z.number().int().nonnegative(),
      mountedTerminals: z.number().int().nonnegative(),
    })
    .optional(),
  foregroundCjkCheck: z
    .object({
      token: z.string(),
      ptyMatched: z.boolean(),
      screenMatched: z.boolean(),
      imePreeditVerified: z.boolean().optional(),
      passed: z.boolean(),
    })
    .nullable(),
});

export type WorkloadMeasurement = z.infer<typeof workloadMeasurementSchema>;

export const workbench94ReportSchema = z.object({
  schemaVersion: z.literal(1),
  ticket: z.string().min(1),
  mode: z.enum(["smoke", "formal"]),
  measuredAt: z.string(),
  env: z.object({
    machine: z.string(),
    chip: z.string(),
    os: z.string(),
    hcVersion: z.string(),
    electronVersion: z.string(),
    sigoCommit: z.string(),
    windowPt: z.object({ width: z.number().positive(), height: z.number().positive() }),
    retinaDisplay: z.object({
      name: z.string(),
      refreshHz: z.number().positive(),
      scaleFactor: z.number().positive(),
    }),
    connectedDisplays: z.array(connectedDisplaySchema),
  }),
  topology: z.object({
    configured: z.object({
      localSpaces: z.number().int().nonnegative(),
      localTabs: z.number().int().nonnegative(),
      localMountedPanes: z.number().int().nonnegative(),
      localMountedLivePanes: z.number().int().nonnegative(),
      localMountedFinishedPanes: z.number().int().nonnegative(),
      localLiveTerminals: z.number().int().nonnegative(),
      localFinishedTerminals: z.number().int().nonnegative(),
      localTotalTerminals: z.number().int().nonnegative(),
      remoteSpaces: z.number().int().nonnegative(),
      remoteTabs: z.number().int().nonnegative(),
      remoteMountedPanes: z.number().int().nonnegative(),
      totalSpaces: z.number().int().nonnegative(),
      totalMountedTabs: z.number().int().nonnegative(),
      totalMountedPanes: z.number().int().nonnegative(),
      backgroundAgentPanes: z.number().int().nonnegative(),
    }),
    verifiedDom: z.object({
      mountedTabPanels: z.number().int().nonnegative(),
      mountedPaneCards: z.number().int().nonnegative().optional(),
      mountedSurfaceCanvases: z.number().int().nonnegative(),
      mountedExitBars: z.number().int().nonnegative().optional(),
      /** Terminals mounted by the workbench runtime, shown or not (SIGO-530); null before the runtime existed. */
      runtimeMounted: z.number().int().nonnegative().nullable().optional(),
      windowInnerPt: z.object({
        width: z.number().nonnegative(),
        height: z.number().nonnegative(),
      }),
      devicePixelRatio: z.number().positive(),
    }),
  }),
  workloads: z.array(workloadMeasurementSchema),
  /** Marginal memory of idle background panes: footprint before and after adding `addedPanes` never-shown panes (SIGO-531). */
  marginal: z
    .object({
      addedPanes: z.number().int().positive(),
      mountedBefore: z.number().int().nonnegative(),
      mountedAfter: z.number().int().nonnegative(),
      beforeTotalMiB: z.number().nonnegative(),
      afterTotalMiB: z.number().nonnegative(),
      beforeRendererMiB: z.number().nonnegative(),
      afterRendererMiB: z.number().nonnegative(),
      beforeGpuMiB: z.number().nonnegative(),
      afterGpuMiB: z.number().nonnegative(),
      beforeCompanionMiB: z.number().nonnegative(),
      afterCompanionMiB: z.number().nonnegative(),
      perPaneMiB: z.number(),
    })
    .optional(),
  causalAttribution: z.array(z.string()).optional(),
});

export type Workbench94Report = z.infer<typeof workbench94ReportSchema>;

export function fmt(num: number | null | undefined, digits = 1, suffix = ""): string {
  if (num === null || num === undefined || !Number.isFinite(num)) return "n/a";
  return `${num.toFixed(digits)}${suffix}`;
}

export function formatEffectiveRate(w: WorkloadMeasurement): string {
  const r = w.effectiveRates;
  if (w.id === "agent-title-churn") {
    return `${r.agentTitleEventsPerSec.toFixed(1)} OSC/s`;
  }
  if (w.id === "neighbor-10hz") {
    return `${r.neighborFramesPerSec.toFixed(1)} Hz (${(r.neighborBytesPerSec / 1024).toFixed(1)} KiB/s)`;
  }
  if (w.id === "neighbor-cjk-flood") {
    return `${r.neighborMiBPerSec.toFixed(1)} MiB/s`;
  }
  return "quiet";
}

export function formatK2pDriverCell(driver: K2pDriver | undefined): string {
  return driver === "hid" ? "`hid` (OS CGEvent)" : "`window` (CDP key)";
}

export function formatReportK2pDriverSummary(report: Workbench94Report): string {
  const drivers = new Set<K2pDriver>();
  for (const w of report.workloads) {
    for (const k of w.keyToPixel) {
      drivers.add(k.driver ?? "window");
    }
  }
  if (drivers.size === 0) return "skipped";
  return [...drivers]
    .map((d) =>
      d === "hid"
        ? "`hid` (ScreenCaptureKit + frontmost OS CGEvent HID)"
        : "`window` (ScreenCaptureKit independent window + focus-emulated CDP key dispatch)",
    )
    .join(" + ");
}

export function formatVerifiedDomSummary(
  dom: Workbench94Report["topology"]["verifiedDom"],
): string {
  const runtime =
    dom.runtimeMounted === null || dom.runtimeMounted === undefined
      ? ""
      : `; runtime-mounted terminals: ${dom.runtimeMounted}`;
  if (dom.mountedPaneCards !== undefined && dom.mountedExitBars !== undefined) {
    return `${dom.mountedTabPanels} Tabs / ${dom.mountedPaneCards} pane cards (${dom.mountedSurfaceCanvases} surface canvases + ${dom.mountedExitBars} finished exit bars)${runtime}`;
  }
  return `${dom.mountedTabPanels} Tabs / ${dom.mountedSurfaceCanvases} surface canvases`;
}

/** Render a concise Markdown summary report from a validated Workbench94Report. */
export function renderWorkbench94MarkdownReport(report: Workbench94Report): string {
  const { env, topology } = report;
  const cfg = topology.configured;
  const dom = topology.verifiedDom;
  const scaleTag = `${env.retinaDisplay.scaleFactor}x Retina`;

  const lines: string[] = [
    `# Sigo 94-Pane Production-Scale Desktop Benchmark (${report.ticket}, ${report.mode})`,
    "",
    `- **Measured at**: \`${report.measuredAt}\``,
    `- **Commit**: \`${env.sigoCommit}\` | **hc**: \`${env.hcVersion}\` | **Electron**: \`${env.electronVersion}\``,
    `- **Host**: ${env.machine} (${env.chip}), ${env.os}`,
    `- **Window**: ${env.windowPt.width}x${env.windowPt.height} pt (${scaleTag}) -- ${env.retinaDisplay.name} @ ${env.retinaDisplay.refreshHz}Hz (DPR=${dom.devicePixelRatio})`,
    `- **key-to-pixel Driver**: ${formatReportK2pDriverSummary(report)}`,
    `- **Mounted Topology**: ${cfg.totalMountedTabs} mounted Tabs / ${cfg.totalMountedPanes} mounted Panes (DOM verified: ${formatVerifiedDomSummary(dom)})`,
    `  - Local \`default\` core: ${cfg.localSpaces} Spaces, ${cfg.localTabs} Tabs, ${cfg.localMountedPanes} panes (${cfg.localMountedLivePanes} live + ${cfg.localMountedFinishedPanes} finished; directory ${cfg.localLiveTerminals} live + ${cfg.localFinishedTerminals} finished = ${cfg.localTotalTerminals} terminals)`,
    `  - Loopback \`Machine target\`: ${cfg.remoteSpaces} Space, ${cfg.remoteTabs} Tabs, ${cfg.remoteMountedPanes} live panes`,
    "",
    "## 1. Process CPU, Physical Footprint & Unix Sockets",
    "",
    "| Workload | Effective Rate | Renderer CPU (mean / peak) | GPU CPU (mean / peak) | Host daemon CPU (mean / peak) | Main CPU (mean / peak) | Total Client CPU (mean / peak) | Footprint MiB (Renderer / GPU / Host daemon / Total) | Host daemon -> Core Sockets |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
  ];

  for (const w of report.workloads) {
    const p = w.processes;
    lines.push(
      `| \`${w.id}\` | ${formatEffectiveRate(w)} | ${fmt(p.renderer.cpu.mean, 1, "%")} / ${fmt(p.renderer.cpu.peak, 1, "%")} | ${fmt(p.gpu.cpu.mean, 1, "%")} / ${fmt(p.gpu.cpu.peak, 1, "%")} | ${fmt(p.companion.cpu.mean, 1, "%")} / ${fmt(p.companion.cpu.peak, 1, "%")} | ${fmt(p.main.cpu.mean, 1, "%")} / ${fmt(p.main.cpu.peak, 1, "%")} | ${fmt(p.totalClient.cpu.mean, 1, "%")} / ${fmt(p.totalClient.cpu.peak, 1, "%")} | ${fmt(p.renderer.physicalFootprintMiB, 0)} / ${fmt(p.gpu.physicalFootprintMiB, 0)} / ${fmt(p.companion.physicalFootprintMiB, 0)} / ${fmt(p.totalClient.physicalFootprintMiB, 0)} | ${w.unixSockets.companionToCoreSockets} |`,
    );
  }

  lines.push(
    "",
    "## 2. Main-Thread Panel Commits, Long Tasks & Stage Timings",
    "",
    "| Workload | Panel Commits/s (Panels) | Long Tasks >= 50ms (max / p95) | rAF > 16.7ms / > 33.3ms | GPU Submits/s | Key -> GPU Submit (p50 / p95) | Key -> GPU Done (p50 / p95) | Key -> Next rAF (p50 / p95) |",
    "| --- | --- | --- | --- | --- | --- | --- | --- |",
  );

  for (const w of report.workloads) {
    const ks = w.keyStages;
    lines.push(
      `| \`${w.id}\` | ${w.panelCommits.commitsPerSec.toFixed(1)}/s (${w.panelCommits.distinctPanelsCommitted}) | ${w.stage.longTasks.over50MsCount} (${fmt(w.stage.longTasks.maxMs, 1, " ms")} / ${fmt(w.stage.longTasks.p95Ms, 1, " ms")}) | ${w.stage.raf.longFramesOver16} / ${w.stage.raf.longFramesOver33} | ${w.stage.submitsPerSec.toFixed(1)}/s | ${fmt(ks.keydownToGpuSubmitMs?.p50, 1, " ms")} / ${fmt(ks.keydownToGpuSubmitMs?.p95, 1, " ms")} | ${fmt(ks.keydownToGpuDoneMs?.p50, 1, " ms")} / ${fmt(ks.keydownToGpuDoneMs?.p95, 1, " ms")} | ${fmt(ks.keydownToNextRafMs?.p50, 1, " ms")} / ${fmt(ks.keydownToNextRafMs?.p95, 1, " ms")} |`,
    );
  }

  lines.push(
    "",
    "## 3. ScreenCaptureKit `key-to-pixel` Latency",
    "",
    "| Workload | Driver | Requested Hz | Actual Display | Hits / Misses / Unstable | p50 | p95 | p99 | Mean | Max |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
  );

  let hasK2p = false;
  for (const w of report.workloads) {
    for (const k of w.keyToPixel) {
      hasK2p = true;
      const displayNote = k.matchedPhysicalDisplay
        ? `${k.display} (${k.actualDisplayHz}Hz)`
        : `${k.display} (${k.actualDisplayHz}Hz, single-display fallback)`;
      lines.push(
        `| \`${w.id}\` | ${formatK2pDriverCell(k.driver)} | ${k.requestedHz}Hz | ${displayNote} | ${k.hits} / ${k.misses} / ${k.unstable} | ${fmt(k.p50Ms, 1, " ms")} | ${fmt(k.p95Ms, 1, " ms")} | ${fmt(k.p99Ms, 1, " ms")} | ${fmt(k.meanMs, 1, " ms")} | ${fmt(k.maxMs, 1, " ms")} |`,
      );
    }
  }
  if (!hasK2p) {
    lines.push("| (skipped) | - | - | - | - | - | - | - | - | - |");
  }

  const attached = report.workloads.filter((w) => w.attach !== undefined);
  if (attached.length > 0 || report.marginal) {
    lines.push(
      "",
      "## Attach Channels & Marginal Pane Memory",
      "",
      "| Workload | Open Attach Channels (observe / active) | Terminals with a Channel | Terminals with > 1 Channel | Mounted Terminals | Channels per Mounted Terminal |",
      "| --- | --- | --- | --- | --- | --- |",
    );
    for (const w of attached) {
      const a = w.attach;
      if (!a) continue;
      const ratio = a.mountedTerminals > 0 ? (a.channels / a.mountedTerminals).toFixed(2) : "n/a";
      lines.push(
        `| \`${w.id}\` | ${a.channels} (${a.observe} / ${a.active}) | ${a.terminals} | ${a.duplicated} | ${a.mountedTerminals} | ${ratio} |`,
      );
    }
    const m = report.marginal;
    if (m) {
      lines.push(
        "",
        `- Marginal background pane: +${m.addedPanes} never-shown panes (mounted ${m.mountedBefore} -> ${m.mountedAfter}); total footprint ${fmt(m.beforeTotalMiB, 0)} -> ${fmt(m.afterTotalMiB, 0)} MiB (renderer ${fmt(m.beforeRendererMiB, 0)} -> ${fmt(m.afterRendererMiB, 0)}, GPU ${fmt(m.beforeGpuMiB, 0)} -> ${fmt(m.afterGpuMiB, 0)}, Host daemon ${fmt(m.beforeCompanionMiB, 0)} -> ${fmt(m.afterCompanionMiB, 0)}) = **${fmt(m.perPaneMiB, 2)} MiB per pane**`,
      );
    }
  }

  const cjkChecks = report.workloads.filter((w) => w.foregroundCjkCheck !== null);
  if (cjkChecks.length > 0) {
    lines.push("", "## 4. Foreground CJK + ASCII Delivery & Screen Rendering", "");
    for (const w of cjkChecks) {
      const c = w.foregroundCjkCheck;
      if (c) {
        const imeDetail =
          c.imePreeditVerified !== undefined
            ? `, IME preedit verified: \`${c.imePreeditVerified}\``
            : "";
        lines.push(
          `- \`${w.id}\`: **${c.passed ? "PASSED" : "FAILED"}** (PTY matched: \`${c.ptyMatched}\`, Renderer screen matched: \`${c.screenMatched}\`${imeDetail}, token: \`${c.token}\`)`,
        );
      }
    }
  }

  if (report.causalAttribution && report.causalAttribution.length > 0) {
    lines.push("", "## 5. Hotspot & Causal Attribution", "");
    for (const item of report.causalAttribution) {
      lines.push(`- ${item}`);
    }
  }

  return `${lines.join("\n")}\n`;
}
