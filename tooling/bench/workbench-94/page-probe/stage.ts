// In-page WebGPU/longtask probe, DOM topology, rAF intervals, and the workbench runtime topology.
import type { Page } from "@playwright/test";

import type { LongTaskSample, StageSubmitSample } from "../metrics.ts";

interface MutableSubmitRecord {
  readonly at: number;
  readonly submitCallMs: number;
  gpuDoneAt?: number;
  gpuMs?: number;
}

interface InPageProbeState {
  submits: MutableSubmitRecord[];
  longTasks: LongTaskSample[];
  reset(): void;
}

interface ProbeGlobal {
  __sigoWb94StageProbe?: InPageProbeState;
  sigoPanelCommits?: Map<string, number>;
  sigoTerminalScreen?: {
    screenText?: (canvas: Element) => unknown;
  };
}

/** Install WebGPU `GPUQueue.submit` and `PerformanceObserver("longtask")` hooks in the renderer page. */
export async function installWorkbenchStageProbe(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const state: InPageProbeState = {
      submits: [],
      longTasks: [],
      reset() {
        this.submits.length = 0;
        this.longTasks.length = 0;
      },
    };
    (window as unknown as ProbeGlobal).__sigoWb94StageProbe = state;

    const proto = (globalThis as unknown as { GPUQueue?: { prototype: GPUQueue } }).GPUQueue
      ?.prototype;
    if (proto) {
      // oxlint-disable-next-line typescript/unbound-method -- capture original prototype method and bind receiver via Reflect.apply
      const origSubmit = proto.submit;
      proto.submit = function (commandBuffers) {
        const at = performance.now();
        Reflect.apply(origSubmit, this, [commandBuffers]);
        const submitCallMs = performance.now() - at;
        const rec: MutableSubmitRecord = { at, submitCallMs };
        state.submits.push(rec);
        if (state.submits.length > 25_000) state.submits.splice(0, 5_000);
        void this.onSubmittedWorkDone().then(() => {
          rec.gpuDoneAt = performance.now();
          rec.gpuMs = rec.gpuDoneAt - at;
        });
      };
    }

    if (typeof PerformanceObserver !== "undefined") {
      try {
        const observer = new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) {
            state.longTasks.push({ at: entry.startTime, duration: entry.duration });
          }
        });
        observer.observe({ entryTypes: ["longtask"] });
      } catch {
        // Environment does not support longtask observer.
      }
    }
  });
}

export async function resetInPageStageProbe(page: Page): Promise<void> {
  await page.evaluate(() => {
    (window as unknown as ProbeGlobal).__sigoWb94StageProbe?.reset();
  });
}

export async function readStageProbeAndPanelCommits(page: Page): Promise<{
  readonly submits: readonly StageSubmitSample[];
  readonly longTasks: readonly LongTaskSample[];
  readonly panelCommits: Record<string, number>;
}> {
  return page.evaluate(() => {
    const g = window as unknown as ProbeGlobal;
    const probe = g.__sigoWb94StageProbe;
    const commitsMap = g.sigoPanelCommits;
    const panelCommits: Record<string, number> = {};
    if (commitsMap instanceof Map) {
      for (const [key, count] of commitsMap.entries()) {
        panelCommits[key] = count;
      }
    }
    return {
      submits: probe
        ? probe.submits.map((s) => ({
            at: s.at,
            submitCallMs: s.submitCallMs,
            ...(s.gpuMs !== undefined && { gpuMs: s.gpuMs }),
          }))
        : [],
      longTasks: probe ? [...probe.longTasks] : [],
      panelCommits,
    };
  });
}

export async function readVerifiedDomTopology(page: Page): Promise<{
  readonly mountedTabPanels: number;
  readonly mountedPaneCards: number;
  readonly mountedSurfaceCanvases: number;
  readonly mountedExitBars: number;
  readonly windowInnerPt: { readonly width: number; readonly height: number };
  readonly devicePixelRatio: number;
  readonly hasScreenHook: boolean;
  readonly hasPanelCommitHook: boolean;
}> {
  return page.evaluate(() => {
    const g = window as unknown as ProbeGlobal;
    const tabPanels = document.querySelectorAll(
      '.workbench-tree[data-scene-tab]:not([data-scene-tab=""])',
    ).length;
    const paneCards = document.querySelectorAll(
      '.workbench-tree[data-scene-tab]:not([data-scene-tab=""]) [data-layout-pane]',
    ).length;
    const surfaceCanvases = document.querySelectorAll("canvas[data-surface-pane]").length;
    const exitBars = document.querySelectorAll(
      '.workbench-tree[data-scene-tab]:not([data-scene-tab=""]) [data-slot="pane-exit"]',
    ).length;
    return {
      mountedTabPanels: tabPanels,
      mountedPaneCards: paneCards,
      mountedSurfaceCanvases: surfaceCanvases,
      mountedExitBars: exitBars,
      windowInnerPt: { width: window.innerWidth, height: window.innerHeight },
      devicePixelRatio: window.devicePixelRatio || 1,
      hasScreenHook: typeof g.sigoTerminalScreen?.screenText === "function",
      hasPanelCommitHook: g.sigoPanelCommits instanceof Map,
    };
  });
}

export async function measureRafIntervals(page: Page, durationMs: number): Promise<number[]> {
  return page.evaluate((ms) => {
    return new Promise<number[]>((resolvePromise) => {
      const intervals: number[] = [];
      let last = performance.now();
      const endAt = last + ms;
      const step = (now: number) => {
        intervals.push(now - last);
        last = now;
        if (now < endAt) requestAnimationFrame(step);
        else resolvePromise(intervals);
      };
      requestAnimationFrame((t) => {
        last = t;
        requestAnimationFrame(step);
      });
    });
  }, durationMs);
}

/**
 * Terminals mounted by the workbench runtime (ADR-0049 `window.sigoTerminalRuntime`, SIGO-530) and distinct background-Presized
 * addresses (`window.sigoLocalPresizes`). `runtimeMounted` is null on builds before the runtime, where every mounted terminal still
 * has DOM (count `canvas[data-surface-pane]` instead).
 */
export async function readRuntimeTopology(page: Page): Promise<{
  readonly runtimeMounted: number | null;
  readonly presized: number;
}> {
  return page.evaluate(() => {
    const runtime: unknown = Reflect.get(window, "sigoTerminalRuntime");
    const mounted =
      typeof runtime === "object" && runtime !== null && "mounted" in runtime
        ? (runtime as { mounted(): string[] }).mounted().length
        : null;
    const presizes: unknown = Reflect.get(window, "sigoLocalPresizes");
    const presized = Array.isArray(presizes)
      ? new Set(
          presizes.map((entry: unknown) =>
            typeof entry === "object" && entry !== null && "address" in entry
              ? String(entry.address)
              : "",
          ),
        ).size
      : 0;
    return { runtimeMounted: mounted, presized };
  });
}
