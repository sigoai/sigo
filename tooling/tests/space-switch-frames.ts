import { expect, type Page } from "@playwright/test";

export { classifyWorkbench, type SceneRegions } from "../bench/space-switch/frame-classifier.ts";

export type WorkbenchFrame = { png: Buffer; time: number };

/** Full-page compositor frames emitted by Chromium. The compositor may coalesce frames; timestamp gaps are preserved with the raw images. */
export async function captureWorkbench(page: Page, frames: WorkbenchFrame[] = []) {
  const session = await page.context().newCDPSession(page);
  session.on("Page.screencastFrame", ({ data, metadata, sessionId }) => {
    frames.push({ png: Buffer.from(data, "base64"), time: metadata.timestamp ?? 0 });
    void session.send("Page.screencastFrameAck", { sessionId }).catch(() => undefined);
  });
  const viewport = await page.evaluate(() => ({ maxWidth: innerWidth, maxHeight: innerHeight }));
  const stop = async () => {
    await session.send("Page.stopScreencast");
    await session.detach();
    return frames;
  };
  await session.send("Page.startScreencast", { ...viewport, format: "png", everyNthFrame: 1 });
  try {
    await expect
      .poll(() => frames.length, { message: "等待 Chromium 合成首帧" })
      .toBeGreaterThan(0);
  } catch (error) {
    await stop();
    throw error;
  }
  return stop;
}

export function spaceRowHover(page: Page) {
  return page.evaluate(() => {
    const row = document.querySelector('[data-slot="space-row"]')!;
    const c = document.createElement("canvas").getContext("2d")!;
    c.fillStyle = getComputedStyle(document.querySelector(".workbench-shell")!).backgroundColor;
    c.fillRect(0, 0, 1, 1);
    c.fillStyle = getComputedStyle(row).getPropertyValue("--fill-hover");
    c.fillRect(0, 0, 1, 1);
    return Array.from(c.getImageData(0, 0, 1, 1).data).slice(0, 3);
  });
}
