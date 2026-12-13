// Renderer-side stage probing used by `electron-stage-probe.ts`: installs WebGPU and longtask hooks, then
// reads back submit/frame timings without touching Sigo production code.
import type { Page } from "@playwright/test";

export interface SubmitRecord {
  readonly at: number;
  readonly submitCallMs: number;
  gpuDoneAt?: number;
  gpuMs?: number;
}

interface ProbeWindow {
  __sigoStageProbe?: {
    submits: SubmitRecord[];
    longTasks: { at: number; duration: number }[];
    reset(): void;
  };
}

export async function installStageProbe(page: Page) {
  await page.addInitScript(() => {
    const state = {
      submits: [] as SubmitRecord[],
      longTasks: [] as { at: number; duration: number }[],
      reset() {
        this.submits.length = 0;
        this.longTasks.length = 0;
      },
    };
    (window as unknown as ProbeWindow).__sigoStageProbe = state;

    const proto = (globalThis as unknown as { GPUQueue?: { prototype: GPUQueue } }).GPUQueue
      ?.prototype;
    if (proto) {
      // oxlint-disable-next-line typescript/unbound-method -- save original method and bind this explicitly via Reflect.apply
      const origSubmit = proto.submit;
      proto.submit = function (commandBuffers) {
        const at = performance.now();
        Reflect.apply(origSubmit, this, [commandBuffers]);
        const submitCallMs = performance.now() - at;
        const rec: SubmitRecord = { at, submitCallMs };
        state.submits.push(rec);
        if (state.submits.length > 20_000) state.submits.splice(0, 5000);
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
        // Skip when the environment does not support longtask.
      }
    }
  });
}

export async function waitForPaneReady(page: Page, paneIndex = 0) {
  await page.waitForSelector(".workbench-tree:not([hidden]) [data-slot=pane-card]", {
    timeout: 15_000,
  });
  const card = page.locator(".workbench-tree:not([hidden]) [data-slot=pane-card]").nth(paneIndex);
  await card.locator(".terminal-viewport").waitFor({ state: "visible", timeout: 15_000 });
  return card;
}

export async function measureRafIntervals(page: Page, durationMs: number) {
  return page.evaluate((ms) => {
    return new Promise<{ intervals: number[]; longFramesOver16: number; longFramesOver33: number }>(
      (resolvePromise) => {
        const intervals: number[] = [];
        let last = performance.now();
        const endAt = last + ms;
        const step = (now: number) => {
          intervals.push(now - last);
          last = now;
          if (now < endAt) requestAnimationFrame(step);
          else {
            resolvePromise({
              intervals,
              longFramesOver16: intervals.filter((v) => v > 16.7).length,
              longFramesOver33: intervals.filter((v) => v > 33.3).length,
            });
          }
        };
        requestAnimationFrame((t) => {
          last = t;
          requestAnimationFrame(step);
        });
      },
    );
  }, durationMs);
}

export async function readProbe(page: Page) {
  return page.evaluate(() => {
    const probe = (window as unknown as ProbeWindow).__sigoStageProbe;
    return {
      submits: probe ? [...probe.submits] : [],
      longTasks: probe ? [...probe.longTasks] : [],
    };
  });
}

export async function resetProbe(page: Page) {
  await page.evaluate(() => {
    (window as unknown as ProbeWindow).__sigoStageProbe?.reset();
  });
}
