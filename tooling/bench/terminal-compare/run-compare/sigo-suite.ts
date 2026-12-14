// Sigo desktop side of the same-machine comparison: single-pane key-to-pixel and throughput, then 4+1 multi-pane.
import { join } from "node:path";

import type { ElectronApplication, Page } from "@playwright/test";

import { launchDesktop } from "../../../tests/desktop-fixture.ts";
import type { IsolatedCoreContext } from "../bench-env.ts";
import { runHc } from "../bench-env.ts";
import type { PayloadManifest } from "./manifest.ts";
import { runAsync, sh } from "./process.ts";
import { paneRoi, runK2pWithCpu } from "./stages.ts";

export interface SigoSuiteParams {
  readonly ctx: IsolatedCoreContext;
  readonly root: string;
  readonly mainAddr: string;
  readonly pos120: { readonly x: number; readonly y: number };
  readonly pos60: { readonly x: number; readonly y: number };
  readonly k2pDir: string;
  readonly tpDir: string;
  readonly cpuDir: string;
  readonly shotDir: string;
  readonly manifest: PayloadManifest;
  readonly samples: number;
  readonly runs: number;
  readonly doK2p: boolean;
  readonly doThroughput: boolean;
  readonly doMultipane: boolean;
  readonly floodAddrs: readonly string[];
}

export async function runSigoSuite(params: SigoSuiteParams): Promise<void> {
  const { ctx, manifest, samples, runs } = params;
  console.error("\n=== Sigo 桌面（隔离 core，单窗格 & 4+1 多窗格）===");
  let sigoApp: ElectronApplication | undefined;
  try {
    sigoApp = await launchDesktop(params.root, undefined, { env: { HC_SOCKET: ctx.socket } });
    const page: Page = await sigoApp.firstWindow({ timeout: 15_000 });
    const sigoPid = await sigoApp.evaluate(() => process.pid);
    const app = sigoApp;

    const moveSigo = async (pos: { x: number; y: number }) => {
      await app.evaluate(
        ({ BrowserWindow }, bounds) => {
          const win = BrowserWindow.getAllWindows()[0];
          win?.setBounds(bounds);
          win?.show();
          win?.focus();
        },
        { x: pos.x, y: pos.y, width: 1200, height: 800 },
      );
      await page.waitForTimeout(600);
    };

    await page.locator('[data-space-id="bench-single"]').click();
    await page.waitForSelector(
      ".workbench-tree:not([hidden]) [data-slot=pane-card] .terminal-viewport",
      {
        timeout: 15_000,
      },
    );
    runHc(ctx, ["send", params.mainAddr, "clear\r\n\n\n"]);
    await page.waitForTimeout(600);

    if (params.doK2p) {
      await moveSigo(params.pos120);
      await page
        .locator(".workbench-tree:not([hidden]) [data-slot=pane-card] .terminal-viewport")
        .first()
        .click();
      await page.waitForTimeout(300);
      const roi120 = await paneRoi(page, 0);
      await runK2pWithCpu({
        terminal: "sigo",
        pid: sigoPid,
        samples,
        roi: roi120,
        outputJson: join(params.k2pDir, "sigo-120hz.json"),
        cpuJson: join(params.cpuDir, "sigo-k2p-120hz.json"),
      });

      await moveSigo(params.pos60);
      await page
        .locator(".workbench-tree:not([hidden]) [data-slot=pane-card] .terminal-viewport")
        .first()
        .click();
      await page.waitForTimeout(300);
      const roi60 = await paneRoi(page, 0);
      await runK2pWithCpu({
        terminal: "sigo",
        pid: sigoPid,
        samples,
        roi: roi60,
        outputJson: join(params.k2pDir, "sigo-60hz.json"),
        cpuJson: join(params.cpuDir, "sigo-k2p-60hz.json"),
      });
    }

    if (params.doThroughput) {
      await moveSigo(params.pos120);
      await page
        .locator(".workbench-tree:not([hidden]) [data-slot=pane-card] .terminal-viewport")
        .first()
        .click();
      await page.waitForTimeout(300);
      const roi = await paneRoi(page, 0);

      await runAsync(process.execPath, [
        "tooling/bench/terminal-compare/throughput.ts",
        "run",
        "--terminal",
        "sigo",
        "--pid",
        String(sigoPid),
        "--payload",
        "seq",
        "--payload-bytes",
        String(manifest.seq.bytes),
        "--pty-log",
        manifest.ptyLog,
        "--command",
        `sh ${manifest.seq.script}`,
        "--runs",
        String(runs),
        "--roi",
        roi,
        "--output",
        join(params.tpDir, "sigo-seq.json"),
      ]);

      await runAsync(process.execPath, [
        "tooling/bench/terminal-compare/throughput.ts",
        "run",
        "--terminal",
        "sigo",
        "--pid",
        String(sigoPid),
        "--payload",
        "cjk",
        "--payload-bytes",
        String(manifest.cjk.bytes),
        "--pty-log",
        manifest.ptyLog,
        "--command",
        `sh ${manifest.cjk.script}`,
        "--runs",
        String(runs),
        "--roi",
        roi,
        "--output",
        join(params.tpDir, "sigo-cjk.json"),
      ]);
    }

    if (params.doMultipane) {
      await page.locator('[data-space-id="bench-five"]').click();
      await page
        .locator(".workbench-tree:not([hidden]) [data-slot=pane-card]")
        .nth(4)
        .locator(".terminal-viewport")
        .waitFor({ state: "visible", timeout: 15_000 });
      await moveSigo(params.pos60);

      // Start the 4 flooding panes.
      for (const addr of params.floodAddrs) {
        runHc(ctx, ["send", addr, `sh ${manifest.loop.script}\r`]);
      }
      await page.waitForTimeout(1200);

      const fifth = page
        .locator(".workbench-tree:not([hidden]) [data-slot=pane-card]")
        .nth(4)
        .locator(".terminal-viewport");
      await fifth.click();
      await page.waitForTimeout(300);
      const fifthRoi = await paneRoi(page, 4);
      sh("screencapture", [
        "-x",
        "-R",
        `${params.pos60.x},${params.pos60.y},1200,800`,
        join(params.shotDir, "sigo-multipane.png"),
      ]);

      await runK2pWithCpu({
        terminal: "sigo-multipane",
        pid: sigoPid,
        samples,
        roi: fifthRoi,
        appVersion: `git ${sh("git", ["rev-parse", "--short", "HEAD"])}`,
        outputJson: join(params.k2pDir, "sigo-multipane-60hz.json"),
        cpuJson: join(params.cpuDir, "sigo-multipane-60hz.json"),
      });

      for (const addr of params.floodAddrs) {
        runHc(ctx, ["send", addr, "\x03"]);
      }
    }
  } finally {
    await sigoApp?.close().catch(() => undefined);
  }
}
