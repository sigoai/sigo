// Playwright/Electron renderer probe, window display placement, foreground CJK check,
// and ScreenCaptureKit `key-to-pixel` integration for SIGO-458.
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import type { ElectronApplication, Page } from "@playwright/test";
import { z } from "zod";

import { analyzeRun } from "../key-to-pixel/report.ts";
import { parseRunFile } from "../key-to-pixel/run-file.ts";
import { formatRoi, paneRoi } from "../key-to-pixel/sigo-roi.ts";
import { summarizeLatencies, type LatencySummary } from "../key-to-pixel/stats.ts";
import type { LongTaskSample, StageSubmitSample } from "./metrics.ts";
import type { ConnectedDisplayInfo, K2pTierResult, RefreshTarget } from "./report.ts";
import { runWindowKeyToPixelCapture } from "./window-k2p.ts";
import {
  FOREGROUND_CJK_PROBE_TOKEN,
  verifyForegroundCjkOutput,
  type ForegroundCjkCheckResult,
} from "./workloads.ts";

const HERE = import.meta.dirname;
const K2P_CLI = resolve(HERE, "../key-to-pixel/cli.ts");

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

interface ImeProbeRecord {
  sawStart: boolean;
  updateValues: string[];
  sawEnd: boolean;
  endData: string;
  cleanup?: () => void;
}

interface ProbeGlobal {
  __sigoWb94StageProbe?: InPageProbeState;
  __sigoWb94ImeProbe?: ImeProbeRecord;
  sigoPanelCommits?: Map<string, number>;
  sigoTerminalScreen?: {
    screenText?: (canvas: Element) => unknown;
  };
}

/** Position and resize the Electron BrowserWindow onto the specified display at `windowPt` dimensions. */
export async function placeWindowOnDisplay(
  app: ElectronApplication,
  display: ConnectedDisplayInfo,
  windowPt: { readonly width: number; readonly height: number },
  options: { readonly stealFocus?: boolean } = {},
): Promise<void> {
  const stealFocus = options.stealFocus ?? false;
  await app.evaluate(
    ({ BrowserWindow, screen }, target) => {
      const win = BrowserWindow.getAllWindows()[0];
      if (!win) throw new Error("No Electron BrowserWindow found.");
      const matched =
        screen
          .getAllDisplays()
          .find(
            (d) =>
              Math.abs(d.bounds.x - target.display.x) <= 4 &&
              Math.abs(d.bounds.y - target.display.y) <= 4,
          ) ?? screen.getPrimaryDisplay();
      const area = matched.workArea;
      const x = area.x + Math.max(0, Math.floor((area.width - target.width) / 2));
      const y = area.y + Math.max(0, Math.floor((area.height - target.height) / 2));
      win.setBounds({ x, y, width: target.width, height: target.height });
      if (target.stealFocus) {
        win.show();
        win.focus();
      } else {
        win.showInactive();
      }
    },
    { display, width: windowPt.width, height: windowPt.height, stealFocus },
  );
}

/** Keep `document.hasFocus()` true inside Chromium without stealing macOS OS-level frontmost window focus. */
export async function enableFocusEmulation(page: Page): Promise<() => Promise<void>> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true });
  return async () => {
    await cdp.detach().catch(() => {
      // Ignore if page already closed.
    });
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

async function readEchoFocusState(page: Page, echoPaneId: string) {
  return page.evaluate((paneId) => {
    const active = document.activeElement;
    const label = active?.getAttribute("aria-label") ?? "";
    const inPane = active?.closest("[data-layout-pane]")?.getAttribute("data-layout-pane") ?? "";
    return {
      ok: active instanceof HTMLTextAreaElement && label === "Terminal input" && inPane === paneId,
      element: active
        ? `${active.tagName.toLowerCase()}[aria-label="${label}"] in pane "${inPane}"`
        : "none",
    };
  }, echoPaneId);
}

/** Click the foreground echo pane canvas and verify DOM focus lands on its `Terminal input` textarea. */
export async function focusEchoPaneInput(page: Page, echoPaneId: string): Promise<void> {
  const echoCanvas = page
    .locator(
      `.workbench-tree:not([hidden]):not([data-layer-hidden] *) [data-layout-pane="${echoPaneId}"] .terminal-viewport canvas`,
    )
    .first();
  await echoCanvas.waitFor({ state: "visible", timeout: 15_000 });
  await echoCanvas.click();
  await page.waitForTimeout(120);
  const state = await readEchoFocusState(page, echoPaneId);
  if (!state.ok) {
    throw new Error(`Foreground echo pane input did not receive DOM focus: ${state.element}`);
  }
}

/** Send one probe key through Playwright keyboard input and confirm the isolated PTY shell echoes it. */
export async function proveEchoPtyPath(
  page: Page,
  echoPaneId: string,
  readEchoPty: () => string,
): Promise<void> {
  await focusEchoPaneInput(page, echoPaneId);
  await page.keyboard.press("q");
  const deadline = Date.now() + 5_000;
  while (true) {
    const tail = readEchoPty().trimEnd().split("\n").at(-1) ?? "";
    if (tail.endsWith("q")) break;
    if (Date.now() >= deadline) {
      throw new Error("Probe keystroke did not echo through the isolated foreground PTY.");
    }
    await page.waitForTimeout(80);
  }
  await page.keyboard.press("Backspace");
  await page.waitForTimeout(180);
}

/** Measure in-page `keydown -> GPUQueue.submit -> GPU done -> next rAF` latencies on the foreground echo pane. */
export async function measureForegroundKeyStages(
  page: Page,
  echoPaneId: string,
  samples: number,
): Promise<{
  readonly samplesAttempted: number;
  readonly samplesHit: number;
  readonly keydownToGpuSubmitMs: LatencySummary | null;
  readonly keydownToGpuDoneMs: LatencySummary | null;
  readonly keydownToNextRafMs: LatencySummary | null;
}> {
  if (samples <= 0) {
    return {
      samplesAttempted: 0,
      samplesHit: 0,
      keydownToGpuSubmitMs: null,
      keydownToGpuDoneMs: null,
      keydownToNextRafMs: null,
    };
  }

  await focusEchoPaneInput(page, echoPaneId);
  const toSubmitMs: number[] = [];
  const toGpuDoneMs: number[] = [];
  const toNextRafMs: number[] = [];

  const cdp = await page.context().newCDPSession(page);
  try {
    for (let i = 0; i < samples; i += 1) {
      await resetInPageStageProbe(page);
      const t0 = await page.evaluate(() => performance.now());
      await cdp.send("Input.dispatchKeyEvent", {
        type: "keyDown",
        text: "x",
        key: "x",
        code: "KeyX",
        windowsVirtualKeyCode: 88,
      });
      await cdp.send("Input.dispatchKeyEvent", {
        type: "keyUp",
        key: "x",
        code: "KeyX",
        windowsVirtualKeyCode: 88,
      });

      const deadline = Date.now() + 600;
      let hit: { at: number; gpuDoneAt: number } | undefined;
      while (Date.now() < deadline) {
        const found = await page.evaluate((since) => {
          const probe = (window as unknown as ProbeGlobal).__sigoWb94StageProbe;
          const match = probe?.submits.find((s) => s.at >= since && s.gpuDoneAt !== undefined);
          return match && match.gpuDoneAt !== undefined
            ? { at: match.at, gpuDoneAt: match.gpuDoneAt }
            : null;
        }, t0);
        if (found) {
          hit = found;
          break;
        }
        await page.waitForTimeout(4);
      }

      if (hit) {
        const rafAt = await page.evaluate(
          () => new Promise<number>((r) => requestAnimationFrame(() => r(performance.now()))),
        );
        toSubmitMs.push(Math.max(0, hit.at - t0));
        toGpuDoneMs.push(Math.max(0, hit.gpuDoneAt - t0));
        toNextRafMs.push(Math.max(0, rafAt - t0));
      }

      await page.keyboard.press("Backspace");
      await page.waitForTimeout(70);
    }
  } finally {
    await cdp.detach().catch(() => {
      // Ignore if session already detached.
    });
  }

  return {
    samplesAttempted: samples,
    samplesHit: toGpuDoneMs.length,
    keydownToGpuSubmitMs: toSubmitMs.length > 0 ? summarizeLatencies(toSubmitMs) : null,
    keydownToGpuDoneMs: toGpuDoneMs.length > 0 ? summarizeLatencies(toGpuDoneMs) : null,
    keydownToNextRafMs: toNextRafMs.length > 0 ? summarizeLatencies(toNextRafMs) : null,
  };
}

/**
 * Verify IME preedit composition (`compositionstart` -> `compositionupdate` -> `compositionend`)
 * withholds uncommitted preedit bytes from the PTY, and committed CJK + ASCII text renders on canvas.
 */
export async function verifyForegroundCjkInteractive(
  page: Page,
  echoPaneId: string,
  readEchoPty: () => string,
): Promise<ForegroundCjkCheckResult> {
  await focusEchoPaneInput(page, echoPaneId);

  const tokenPrefix = "SIGO458_CJK_";
  const committedCjk = FOREGROUND_CJK_PROBE_TOKEN.slice(tokenPrefix.length);
  const preeditOnly = "zhongwen_preedit_uncommitted";

  await page.evaluate(() => {
    const g = window as unknown as ProbeGlobal;
    g.__sigoWb94ImeProbe?.cleanup?.();
    const active = document.activeElement;
    if (!(active instanceof HTMLElement)) {
      throw new Error("Expected focused terminal input element before IME composition probe.");
    }
    const record: ImeProbeRecord = {
      sawStart: false,
      updateValues: [],
      sawEnd: false,
      endData: "",
    };
    const onStart = () => {
      record.sawStart = true;
    };
    const onUpdate = (event: CompositionEvent) => {
      record.updateValues.push(event.data);
    };
    const onEnd = (event: CompositionEvent) => {
      record.sawEnd = true;
      record.endData = event.data;
    };
    active.addEventListener("compositionstart", onStart);
    active.addEventListener("compositionupdate", onUpdate);
    active.addEventListener("compositionend", onEnd);
    record.cleanup = () => {
      active.removeEventListener("compositionstart", onStart);
      active.removeEventListener("compositionupdate", onUpdate);
      active.removeEventListener("compositionend", onEnd);
    };
    g.__sigoWb94ImeProbe = record;
  });

  let preeditWithheld = false;
  const cdp = await page.context().newCDPSession(page);
  try {
    await page.keyboard.insertText(`echo ${tokenPrefix}`);
    await page.waitForTimeout(80);

    await cdp.send("Input.imeSetComposition", {
      text: preeditOnly,
      selectionStart: preeditOnly.length,
      selectionEnd: preeditOnly.length,
    });
    await page.waitForTimeout(150);
    const ptyDuringPreedit = readEchoPty();
    preeditWithheld = !ptyDuringPreedit.includes(preeditOnly);

    await cdp.send("Input.insertText", { text: committedCjk });
    await page.keyboard.press("Enter");
  } finally {
    await cdp.detach().catch(() => {
      // Ignore if session already detached.
    });
  }

  const imeEvents = await page.evaluate(() => {
    const g = window as unknown as ProbeGlobal;
    const rec = g.__sigoWb94ImeProbe;
    rec?.cleanup?.();
    delete g.__sigoWb94ImeProbe;
    return {
      sawStart: rec?.sawStart ?? false,
      updateValues: rec?.updateValues ?? [],
      sawEnd: rec?.sawEnd ?? false,
      endData: rec?.endData ?? "",
    };
  });

  const deadline = Date.now() + 6_000;
  let ptyText = "";
  while (Date.now() < deadline) {
    ptyText = readEchoPty();
    if (ptyText.includes(FOREGROUND_CJK_PROBE_TOKEN)) break;
    await page.waitForTimeout(80);
  }

  // Wait one frame for parser worker -> SAB -> WebGPU canvas commit.
  await page.waitForTimeout(160);

  const echoCanvas = page
    .locator(
      `.workbench-tree:not([hidden]):not([data-layer-hidden] *) [data-layout-pane="${echoPaneId}"] .terminal-viewport canvas`,
    )
    .first();

  const screenText = await echoCanvas.evaluate(async (canvas) => {
    const g = window as unknown as ProbeGlobal;
    const fn = g.sigoTerminalScreen?.screenText;
    if (typeof fn !== "function") return "";
    const out = await fn(canvas);
    return typeof out === "string" ? out : "";
  });

  await page.keyboard.type("clear");
  await page.keyboard.press("Enter");
  await page.waitForTimeout(200);

  const imePreeditVerified =
    preeditWithheld &&
    !ptyText.includes(preeditOnly) &&
    imeEvents.sawStart &&
    imeEvents.updateValues.includes(preeditOnly) &&
    imeEvents.sawEnd &&
    imeEvents.endData === committedCjk;

  return verifyForegroundCjkOutput({ ptyText, screenText, imePreeditVerified });
}

const windowViewportRectSchema = z.object({
  outerWidth: z.number(),
  outerHeight: z.number(),
  innerWidth: z.number(),
  innerHeight: z.number(),
  rect: z.object({
    x: z.number(),
    y: z.number(),
    width: z.number(),
    height: z.number(),
  }),
});

async function computeEchoWindowRoi(page: Page, echoPaneId: string): Promise<string> {
  const raw = await page
    .locator(
      `.workbench-tree:not([hidden]):not([data-layer-hidden] *) [data-layout-pane="${echoPaneId}"] .terminal-viewport`,
    )
    .first()
    .evaluate((el) => {
      const r = el.getBoundingClientRect();
      return {
        outerWidth: window.outerWidth,
        outerHeight: window.outerHeight,
        innerWidth: window.innerWidth,
        innerHeight: window.innerHeight,
        rect: { x: r.x, y: r.y, width: r.width, height: r.height },
      };
    });
  const metrics = windowViewportRectSchema.parse(raw);
  return formatRoi(paneRoi(metrics, metrics.rect, 8));
}

function runKeyToPixelCli(repoDir: string, args: readonly string[]): Promise<number | null> {
  return new Promise((resolveExit, reject) => {
    const child = spawn(process.execPath, [K2P_CLI, "run", ...args], {
      cwd: repoDir,
      stdio: "inherit",
    });
    child.once("error", reject);
    child.once("close", resolveExit);
  });
}

/** Run ScreenCaptureKit `key-to-pixel` against the foreground echo pane on a target display refresh tier. */
export async function measureEchoPaneKeyToPixel(params: {
  readonly app: ElectronApplication;
  readonly page: Page;
  readonly mainPid: number;
  readonly echoPaneId: string;
  readonly target: RefreshTarget;
  readonly windowPt: { readonly width: number; readonly height: number };
  readonly samples: number;
  readonly warmup: number;
  readonly driver: "window" | "hid";
  readonly selectInputSource: string;
  readonly outputJsonPath: string;
  readonly repoDir: string;
  readonly sigoCommit: string;
  readonly workloadId: string;
}): Promise<K2pTierResult> {
  const stealFocus = params.driver === "hid";
  await placeWindowOnDisplay(params.app, params.target.display, params.windowPt, { stealFocus });
  await params.page.waitForTimeout(450);

  await focusEchoPaneInput(params.page, params.echoPaneId);
  await params.page.keyboard.type("clear");
  await params.page.keyboard.press("Enter");
  await params.page.waitForTimeout(250);
  await focusEchoPaneInput(params.page, params.echoPaneId);

  const roi = await computeEchoWindowRoi(params.page, params.echoPaneId);
  await mkdir(dirname(params.outputJsonPath), { recursive: true });
  const appVersion = `git ${params.sigoCommit} (wb94 ${params.workloadId})`;

  let runFile;
  if (params.driver === "window") {
    runFile = await runWindowKeyToPixelCapture({
      page: params.page,
      mainPid: params.mainPid,
      roi,
      samples: params.samples,
      warmup: params.warmup,
      appVersion,
      font: "JetBrains Mono 14",
      outputJsonPath: params.outputJsonPath,
    });
  } else {
    await params.app.evaluate(({ app: electronApp, BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0];
      electronApp.focus({ steal: true });
      win?.moveTop();
      win?.focus();
    });

    const args = [
      "--terminal",
      "sigo",
      "--pid",
      String(params.mainPid),
      "--font",
      "JetBrains Mono 14",
      "--app-version",
      appVersion,
      "--window",
      `${params.windowPt.width}x${params.windowPt.height}`,
      "--roi",
      roi,
      "--samples",
      String(params.samples),
      "--warmup",
      String(params.warmup),
      "--select-input-source",
      params.selectInputSource,
      "--output",
      params.outputJsonPath,
    ];

    const exitCode = await runKeyToPixelCli(params.repoDir, args);
    if (exitCode !== 0) {
      throw new Error(
        `key-to-pixel CLI exited with code ${exitCode} for workload "${params.workloadId}" (${params.target.requestedHz}Hz).`,
      );
    }
    runFile = parseRunFile(readFileSync(params.outputJsonPath, "utf8"));
  }

  // Clear typed probe characters so the next round begins with a clean prompt.
  const focusAfter = await readEchoFocusState(params.page, params.echoPaneId);
  if (!focusAfter.ok) {
    throw new Error(
      `Echo pane lost DOM focus during key-to-pixel capture (${params.workloadId}): ${focusAfter.element}`,
    );
  }
  await params.page.keyboard.press("Control+u");
  await params.page.keyboard.type("clear");
  await params.page.keyboard.press("Enter");
  await params.page.waitForTimeout(200);

  const analysis = analyzeRun(runFile, { minChangedPixels: 20, timeoutMs: 500 });
  const summary = analysis.summary;

  return {
    driver: params.driver,
    requestedHz: params.target.requestedHz,
    actualDisplayHz: runFile.meta.refreshHz,
    display: runFile.meta.display,
    matchedPhysicalDisplay: params.target.matched,
    hits: summary?.n ?? 0,
    misses: analysis.misses,
    unstable: analysis.unstable,
    p50Ms: summary?.p50 ?? null,
    p95Ms: summary?.p95 ?? null,
    p99Ms: summary?.p99 ?? null,
    meanMs: summary?.mean ?? null,
    minMs: summary?.min ?? null,
    maxMs: summary?.max ?? null,
  };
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
