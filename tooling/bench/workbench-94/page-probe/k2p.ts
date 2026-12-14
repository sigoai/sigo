// ScreenCaptureKit `key-to-pixel` measurement of the foreground echo pane.
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import type { ElectronApplication, Page } from "@playwright/test";
import { z } from "zod";

import { analyzeRun } from "../../key-to-pixel/report.ts";
import { parseRunFile } from "../../key-to-pixel/run-file.ts";
import { formatRoi, paneRoi } from "../../key-to-pixel/sigo-roi.ts";
import type { K2pTierResult, RefreshTarget } from "../report.ts";
import { runWindowKeyToPixelCapture } from "../window-k2p.ts";
import { focusEchoPaneInput, readEchoFocusState } from "./echo.ts";
import { placeWindowOnDisplay } from "./window.ts";

const HERE = import.meta.dirname;
const K2P_CLI = resolve(HERE, "../../key-to-pixel/cli.ts");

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
