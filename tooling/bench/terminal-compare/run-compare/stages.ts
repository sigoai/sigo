// Measurement stages shared by the Ghostty and Sigo comparison suites.
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import type { Page } from "@playwright/test";

import { startCpuMonitor } from "../cpu-monitor.ts";
import { runAsync } from "./process.ts";

export const FONT_LABEL = "JetBrains Mono 14";

export async function runK2pWithCpu(options: {
  terminal: string;
  pid: number;
  roi?: string;
  appVersion?: string;
  outputJson: string;
  cpuJson: string;
  samples?: number;
}) {
  const monitor = startCpuMonitor(options.pid, 200);
  try {
    await runAsync(process.execPath, [
      "tooling/bench/key-to-pixel/cli.ts",
      "run",
      "--terminal",
      options.terminal,
      "--pid",
      String(options.pid),
      "--font",
      FONT_LABEL,
      "--samples",
      String(options.samples ?? 120),
      ...(options.roi ? ["--roi", options.roi] : []),
      ...(options.appVersion ? ["--app-version", options.appVersion] : []),
      "--output",
      options.outputJson,
    ]);
  } finally {
    const cpu = await monitor.stop();
    await mkdir(resolve(options.cpuJson, ".."), { recursive: true });
    await writeFile(options.cpuJson, `${JSON.stringify(cpu, null, 2)}\n`, "utf8");
  }
}

export async function paneRoi(page: Page, paneIndex: number): Promise<string> {
  const box = await page
    .locator(".workbench-tree:not([hidden]) [data-slot=pane-card]")
    .nth(paneIndex)
    .locator(".terminal-viewport")
    .boundingBox();
  if (!box) throw new Error(`读不到窗格 ${paneIndex} 的矩形区域`);
  // Inset by 4pt to avoid the card border or rounded corners.
  const inset = 4;
  return `${Math.round(box.x + inset)},${Math.round(box.y + inset)},${Math.round(box.width - inset * 2)},${Math.round(box.height - inset * 2)}`;
}
