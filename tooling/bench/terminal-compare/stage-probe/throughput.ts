// Single-pane throughput stages: command trigger -> PTY write completion versus last GPU submit + GPU done.
import { readFile, writeFile } from "node:fs/promises";

import type { Page } from "@playwright/test";

import { summarizeLatencies } from "../../key-to-pixel/stats.ts";
import { startCpuMonitor } from "../cpu-monitor.ts";
import { summarizeThroughputRuns } from "../detect-throughput.ts";
import { readProbe, resetProbe, waitForPaneReady } from "./page.ts";

/** Poll for the flag file until the command finishes; rethrow non-ENOENT errors immediately. */
async function waitForFlagFile(flagPath: string, deadline: number): Promise<boolean> {
  while (Date.now() < deadline) {
    try {
      await readFile(flagPath, "utf8");
      return true;
    } catch (error: unknown) {
      if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw error;
      await new Promise((r) => setTimeout(r, 15));
    }
  }
  return false;
}

/** Measure single-pane throughput: command trigger -> PTY write completion vs last GPUQueue.submit + onSubmittedWorkDone completion. */
export async function measureSingleThroughputStages(
  page: Page,
  scriptPath: string,
  ptyLogPath: string,
  payloadBytes: number,
  runs: number,
  electronPid: number,
) {
  const card = await waitForPaneReady(page, 0);
  await card.locator(".terminal-viewport").click();
  await page.waitForTimeout(200);
  await writeFile(ptyLogPath, "", "utf8");

  const gpuEndDurations: number[] = [];
  const ptyDurations: number[] = [];
  const submitCounts: number[] = [];
  const perFrameGpuMs: number[] = [];
  const longTaskCountList: number[] = [];
  const monitor = startCpuMonitor(electronPid, 200);

  for (let i = -1; i < runs; i += 1) {
    const doneFlag = `${ptyLogPath}.flag.${i + 2}`;
    await page.keyboard.type("clear");
    await page.keyboard.press("Enter");
    await page.waitForTimeout(300);

    await page.keyboard.type(`sh ${scriptPath} ${doneFlag}`);
    await page.waitForTimeout(120);
    await resetProbe(page);

    const t0 = await page.evaluate(() => performance.now());
    await page.keyboard.press("Enter");

    const deadline = Date.now() + 120_000;
    if (!(await waitForFlagFile(doneFlag, deadline))) {
      throw new Error(`命令执行超时：${scriptPath}`);
    }

    let lastCount = -1;
    let quietSince = Date.now();
    while (Date.now() < deadline) {
      const { submits } = await readProbe(page);
      if (submits.length !== lastCount) {
        lastCount = submits.length;
        quietSince = Date.now();
      } else if (Date.now() - quietSince >= 400) {
        break;
      }
      await page.waitForTimeout(25);
    }

    const { submits, longTasks } = await readProbe(page);
    const valid = submits.filter((s) => s.at >= t0 && s.gpuDoneAt !== undefined);
    const last = valid.at(-1);

    if (i >= 0 && last?.gpuDoneAt !== undefined) {
      gpuEndDurations.push(last.gpuDoneAt - t0);
      submitCounts.push(valid.length);
      longTaskCountList.push(longTasks.length);
      for (const s of valid) {
        if (s.gpuMs !== undefined) perFrameGpuMs.push(s.gpuMs);
      }
    }
  }

  const cpu = await monitor.stop();
  const ptyLines = (await readFile(ptyLogPath, "utf8"))
    .trim()
    .split("\n")
    .filter(Boolean)
    .map(Number)
    .slice(1);
  for (const value of ptyLines) {
    if (Number.isFinite(value)) ptyDurations.push(value);
  }

  return {
    runs,
    gpuEndDurations,
    ptyDurations,
    submitCounts,
    longTaskCounts: longTaskCountList,
    gpuEndSummary:
      gpuEndDurations.length > 0
        ? summarizeThroughputRuns(gpuEndDurations, payloadBytes)
        : undefined,
    ptySummary:
      ptyDurations.length > 0 ? summarizeThroughputRuns(ptyDurations, payloadBytes) : undefined,
    perFrameGpuMs: perFrameGpuMs.length > 0 ? summarizeLatencies(perFrameGpuMs) : undefined,
    cpu: { total: cpu.total, renderer: cpu.renderer, gpu: cpu.gpu },
  };
}
