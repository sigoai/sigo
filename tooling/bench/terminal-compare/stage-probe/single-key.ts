// Single-pane key latency stages: keydown -> GPUQueue.submit -> onSubmittedWorkDone() -> next rAF.
import type { Page } from "@playwright/test";

import { summarizeLatencies } from "../../key-to-pixel/stats.ts";
import { readProbe, resetProbe, waitForPaneReady, type SubmitRecord } from "./page.ts";

export async function measureSingleKeyStages(page: Page, samples = 60) {
  const card = await waitForPaneReady(page, 0);
  await card.locator(".terminal-viewport").click();
  await page.waitForTimeout(250);
  await page.keyboard.type("clear");
  await page.keyboard.press("Enter");
  await page.waitForTimeout(400);

  const toSubmitMs: number[] = [];
  const gpuWaitMs: number[] = [];
  const totalToGpuDoneMs: number[] = [];
  const toNextRafMs: number[] = [];
  const submitCallMs: number[] = [];

  const cdp = await page.context().newCDPSession(page);
  try {
    for (let i = 0; i < samples; i += 1) {
      await resetProbe(page);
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
      let first: SubmitRecord | undefined;
      while (Date.now() < deadline) {
        const { submits } = await readProbe(page);
        const found = submits.find((s) => s.at >= t0 && s.gpuDoneAt !== undefined);
        if (found) {
          first = found;
          break;
        }
        await page.waitForTimeout(4);
      }

      if (first && first.gpuDoneAt !== undefined && first.gpuMs !== undefined) {
        const rafAt = await page.evaluate(
          () => new Promise<number>((r) => requestAnimationFrame(() => r(performance.now()))),
        );
        toSubmitMs.push(first.at - t0);
        gpuWaitMs.push(first.gpuMs);
        totalToGpuDoneMs.push(first.gpuDoneAt - t0);
        toNextRafMs.push(rafAt - t0);
        submitCallMs.push(first.submitCallMs);
      }

      await page.keyboard.press("Backspace");
      await page.waitForTimeout(90);
    }
  } finally {
    await cdp.detach().catch(() => {
      // Ignore if the page or CDP session is already closed.
    });
  }

  return {
    samplesAttempted: samples,
    samplesHit: totalToGpuDoneMs.length,
    keydownToGpuSubmitMs: toSubmitMs.length ? summarizeLatencies(toSubmitMs) : undefined,
    submitCallCpuMs: submitCallMs.length ? summarizeLatencies(submitCallMs) : undefined,
    gpuWorkMs: gpuWaitMs.length ? summarizeLatencies(gpuWaitMs) : undefined,
    keydownToGpuDoneMs: totalToGpuDoneMs.length ? summarizeLatencies(totalToGpuDoneMs) : undefined,
    keydownToNextRafMs: toNextRafMs.length ? summarizeLatencies(toNextRafMs) : undefined,
  };
}
