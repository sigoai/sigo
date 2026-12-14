// Zod report schema for the 94-pane desktop benchmark (SIGO-458).
import { z } from "zod";

import { WORKBENCH_94_WORKLOADS } from "../workloads.ts";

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
