// Two rulers for per-frame sampling (SIGO-290):
// - `cdp`: Chromium's `Page.startScreencast` (compositor-produced full-page frames timestamped at frame swap);
// - `sck`: macOS ScreenCaptureKit recording Chromium's headed window (frames actually composited to screen by WindowServer, displayTime),
//   completely independent of CDP, used to tell whether a "1-frame gap between canvas and DOM" is real or a screencast sampling artifact.
// Both return the same shape: PNG, wall-clock display time (epoch ms), and vertical/horizontal viewport offset inside the frame (window frames include browser chrome).
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { chromium, type Browser, type Page } from "@playwright/test";

import { startWindowCapture } from "../bench/space-switch/window-capture.ts";
import { captureWorkbench } from "./space-switch-frames.ts";

export interface SampledFrame {
  readonly png: Buffer;
  /** Wall-clock time (epoch ms) when the frame was presented (swapped). */
  readonly time: number;
}

export interface FrameSampler {
  readonly kind: "cdp" | "sck";
  /** Top-left position of the page viewport in the frame (CSS pixels; frames are output at 1 pixel per CSS pixel). */
  readonly offset: { x: number; y: number };
  /** Sample every frame presented during an action (captures a static baseline before the action and waits `settleMs` after). */
  sample(action: () => Promise<void>, settleMs?: number): Promise<SampledFrame[]>;
}

export function cdpSampler(page: Page): FrameSampler {
  return {
    kind: "cdp",
    offset: { x: 0, y: 0 },
    async sample(action, settleMs = 600) {
      const stop = await captureWorkbench(page);
      try {
        await page.waitForTimeout(150);
        await action();
        await page.waitForTimeout(settleMs);
      } catch (error) {
        await stop();
        throw error;
      }
      return (await stop()).map(({ png, time }) => ({ png, time: time * 1000 }));
    },
  };
}

/** External prerequisites for the SCK sampler: compiled capture.swift (`SIGO_TEST_WINDOW_CAPTURE`) and Screen Recording permission. */
export const windowCaptureBinary = process.env.SIGO_TEST_WINDOW_CAPTURE;

interface HeadedBrowser {
  readonly browser: Browser;
  readonly pid: number;
  close(): Promise<void>;
}

/** Launch a headed Chromium (SCK records by PID and native window ID). */
export async function launchHeaded(args: readonly string[]): Promise<HeadedBrowser> {
  const server = await chromium.launchServer({ headless: false, args: [...args] });
  const pid = server.process().pid;
  if (!pid) throw new Error("拿不到 Chromium 的进程号");
  const browser = await chromium.connect(server.wsEndpoint());
  return {
    browser,
    pid,
    async close() {
      await browser.close().catch(() => undefined);
      await server.close();
    },
  };
}

const windowListing = (binary: string, pid: number) =>
  execFileSync(binary, ["--windows", String(pid)], { encoding: "utf8" })
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, unknown>)
    .filter((event) => event.type === "window");

/** Locate the browser window containing the page by its title and record that window. */
export async function sckSampler(binary: string, pid: number, page: Page): Promise<FrameSampler> {
  const marker = `sigo-capture-${Date.now()}`;
  await page.evaluate((title) => {
    document.title = title;
  }, marker);
  await page.waitForTimeout(300);
  const window = windowListing(binary, pid).find((entry) => String(entry.title).includes(marker));
  if (!window) throw new Error("找不到页面所在的浏览器窗口（屏幕录制权限？）");
  const windowID = Number(window.windowID);
  const viewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
  const offset = {
    x: Math.round((Number(window.width) - viewport.width) / 2),
    y: Math.round(Number(window.height) - viewport.height),
  };
  return {
    kind: "sck",
    offset,
    async sample(action, settleMs = 600) {
      const directory = mkdtempSync("/tmp/hb-sck-");
      const capture = startWindowCapture(binary, pid, windowID, directory, { srgb: true });
      try {
        await capture.ready();
        const before = await capture.synchronize();
        // Correspondence between hrtime and wall clock: read both at the same instant.
        const hr = process.hrtime.bigint();
        const wall = Date.now();
        await page.waitForTimeout(150);
        await action();
        await page.waitForTimeout(settleMs);
        const after = await capture.synchronize();
        await capture.stop();
        // Offset between mach and hrtime: take the midpoint of the round with the shortest RTT across before/after samples.
        const best = [...before, ...after].toSorted((a, b) => a.rtt - b.rtt)[0];
        if (!best) throw new Error("窗口采样没有时钟对照");
        const machMinusHr = (best.low + best.high) / 2;
        return capture.frames
          .filter((frame) => frame.file && frame.displayNs)
          .map((frame) => {
            const machNs = Number(frame.displayNs);
            const hrNs = machNs - machMinusHr;
            return {
              png: readFileSync(join(directory, frame.file!)),
              time: wall + (hrNs - Number(hr)) / 1e6,
            };
          });
      } catch (error) {
        await capture.stop().catch(() => undefined);
        throw error;
      }
    },
  };
}
