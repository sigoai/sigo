import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import { evidenceDir } from "./core-fixture.ts";
import {
  activePanes,
  center,
  markersIn,
  openWorkbench,
  runSwitches,
  SCENES,
  shownScene,
  sidebarRight,
  spaceRow,
  startWorkbench,
  summarize,
  switchOnce,
  type Scene,
  type SwitchReading,
  type Workbench,
} from "./local-switch-fixture.ts";
import { LANES, requirePerfLane } from "./perf-lane.ts";
import { decodePng } from "./png-pixels.ts";
import { cdpSampler, launchHeaded, sckSampler, windowCaptureBinary } from "./window-frames.ts";

// SIGO-290 (ADR-0028): All local Terminals stay mounted, and Space / Tab / Inbox switching renders in place.
// Using a real isolated core, each probe Terminal draws a unique color marker on line 2 (sceneMarkers continuous,
// with a TICK every 150 ms on line 4). Frame-by-frame sampling verifies that sidebar/Tab selection background
// and the main scene color marker switch in the same frame, with no intermediate frames (blank, mixed, or missing markers).
// Readings split first visit vs revisit. Two rulers: CDP screencast (default) and ScreenCaptureKit recording
// a headed window (`SIGO_TEST_WINDOW_CAPTURE` as an independent reference).

test.setTimeout(300_000);

const hc = process.env.SIGO_TEST_HC;
const GPU_ARGS = [
  "--enable-unsafe-webgpu",
  ...(process.platform === "darwin" ? ["--use-angle=metal"] : []),
  "--ignore-gpu-blocklist",
  "--enable-gpu",
];
test.use({ launchOptions: { args: GPU_ARGS } });

// Rendering commits only on the main thread (ADR-0028); run identical assertions for WebGPU and forced WebGL2 (SIGO-292).
const BACKENDS = ["auto", "webgl2"] as const;

for (const backend of BACKENDS)
  for (const { perf, tag } of LANES) {
    const variant = `main-${backend}`;
    test(`即时切换（${variant}，CDP 逐帧）：Space、Tab、Inbox 首次与回访同帧、无中间帧，后台持续更新，PTY 尺寸不变${tag}`, async ({
      page,
    }) => {
      test.skip(!hc, "需要 SIGO_TEST_HC：色标与 PTY 尺寸要真实 core");
      requirePerfLane(perf);
      let workbench: Workbench | undefined;
      try {
        workbench = await startWorkbench(false);
        await openWorkbench(page, workbench, backend);
        const { readings, settled } = await runSwitches(page, cdpSampler(page), workbench);
        const summary = summarize(readings);
        writeFileSync(
          join(evidenceDir("SIGO-290"), `switch-cdp-${variant}.json`),
          JSON.stringify({ backend, settled, summary, readings }, null, 2),
        );
        console.log(`SIGO-290 切换（CDP ${variant}）`, JSON.stringify(summary));
        // runSwitches already asserted the functional part: every switch lands on its target scene, background Tabs keep
        // updating, and PTY sizes settle. Frame-by-frame timing is the perf lane's.
        if (perf)
          for (const reading of readings) {
            expect(reading.firstChangeMs, `${reading.name} 有变化帧`).toBeDefined();
            expect(reading.intermediate, `${reading.name} 主区中间帧`).toEqual([]);
            expect(reading.blanks, `${reading.name} 空白或「完整画面」帧`).toEqual([]);
            // Main-thread commit: sidebar/Tab selection and main area land in the same frame.
            expect(reading.sameFrame, `${reading.name} 同帧`).toBe(true);
            test.info().annotations.push({
              type: `${variant} ${reading.name}（${reading.visit}）`,
              description: JSON.stringify({
                sameFrame: reading.sameFrame,
                split: reading.splitFrames,
              }),
            });
          }
      } finally {
        await workbench?.stop();
      }
    });
  }

test("即时切换（ScreenCaptureKit 录窗口对照）", async () => {
  test.skip(
    !hc || !windowCaptureBinary,
    "需要 SIGO_TEST_HC 与 SIGO_TEST_WINDOW_CAPTURE（capture.swift）",
  );
  const headed = await launchHeaded(GPU_ARGS);
  let workbench: Workbench | undefined;
  try {
    workbench = await startWorkbench(false);
    const context = await headed.browser.newContext({ reducedMotion: "reduce" });
    const page = await context.newPage();
    await openWorkbench(page, workbench, "auto");
    const sampler = await sckSampler(windowCaptureBinary!, headed.pid, page);
    const { readings, settled } = await runSwitches(page, sampler, workbench);
    const summary = summarize(readings);
    writeFileSync(
      join(evidenceDir("SIGO-290"), "switch-sck-main.json"),
      JSON.stringify({ offset: sampler.offset, settled, summary, readings }, null, 2),
    );
    console.log("SIGO-290 切换（SCK main）", JSON.stringify(summary));
    for (const reading of readings) {
      expect(reading.blanks, `${reading.name} 空白或「完整画面」帧`).toEqual([]);
      expect(reading.intermediate, `${reading.name} 主区中间帧`).toEqual([]);
      expect(reading.sameFrame, `${reading.name} 同帧`).toBe(true);
    }
  } finally {
    await headed.close();
    await workbench?.local.dispose();
    try {
      await workbench?.core.stop();
    } finally {
      if (workbench) rmSync(workbench.root, { recursive: true, force: true });
    }
  }
});

for (const { perf, tag } of LANES)
  test(`连续快速点击、前进后退、命令面板只呈现最后意图；25 MB/s 刷屏时切换与其他窗格回显不受影响${tag}`, async ({
    page,
  }) => {
    test.skip(!hc, "需要 SIGO_TEST_HC");
    requirePerfLane(perf);
    let workbench: Workbench | undefined;
    try {
      workbench = await startWorkbench(true);
      await openWorkbench(page, workbench, "auto");
      const left = await sidebarRight(page);
      const sampler = cdpSampler(page);
      const url = () => new URL(page.url()).searchParams.get("space");

      // Rapid clicks across Spaces 2 -> 1 -> 2: settles on Space 2, and URL matches Space 2.
      const rapid = await sampler.sample(async () => {
        for (const name of ["乙", "甲", "乙"]) {
          const point = await center(spaceRow(page, name));
          await page.mouse.click(point.x, point.y);
        }
      });
      await expect.poll(() => shownScene(page, left)).toBe("b1");
      await expect(spaceRow(page, "乙")).toHaveAttribute("aria-pressed", "true");
      await expect.poll(url).toBe("sb");
      const rapidScenes = rapid.map(({ png }) => {
        const seen = markersIn(decodePng(png), left);
        return (
          (Object.keys(SCENES) as Scene[]).find((scene) =>
            seen.every((p, i) => p === (SCENES[scene] as readonly number[]).includes(i)),
          ) ?? "mid"
        );
      });

      // Browser back returns to Space 1; forward returns to Space 2.
      await page.goBack();
      await expect.poll(() => shownScene(page, left)).toBe("a1");
      await expect(spaceRow(page, "甲")).toHaveAttribute("aria-pressed", "true");
      await page.goForward();
      await expect.poll(() => shownScene(page, left)).toBe("b1");

      // Command palette: search for first Space and select it.
      await page
        .getByRole("complementary", { name: "Sidebar" })
        .getByRole("button", { name: "Jump to terminal or Space" })
        .click();
      const palette = page.getByRole("dialog", { name: "Command palette" });
      await palette.getByPlaceholder("Search or run a command").fill("甲");
      await palette.getByRole("option", { name: /^甲/ }).first().click();
      await expect.poll(() => shownScene(page, left)).toBe("a1");
      await expect.poll(url).toBe("sa");

      // Flood (Terminal in third Space stays mounted receiving bytes in background): switches stay same-frame without intermediate frames, and left Pane echo p95 stays around one frame.
      await page.waitForTimeout(1500);
      const before = workbench.core.floodBytes("flood");
      const floodStarted = Date.now();
      const floodReadings: SwitchReading[] = [];
      for (const [target, from, to, old] of [
        ["乙", "a1", "b1", "甲"],
        ["甲", "b1", "a1", "乙"],
      ] as const)
        floodReadings.push({
          name: `flood space →${target}`,
          visit: "revisit",
          ...(await switchOnce(
            page,
            sampler,
            spaceRow(page, target),
            spaceRow(page, old),
            from,
            to,
          )),
        });
      await activePanes(page).getByRole("region", { name: "Terminal screen" }).first().click();
      let keys = "";
      const echoes: number[] = [];
      for (let index = 0; index < 30; index += 1) {
        const letter = "abcdefghij"[index % 10]!;
        keys += letter.charCodeAt(0).toString(16);
        echoes.push(await echo(page, letter, `KEYS[${keys}`));
      }
      const floodMiBs =
        (workbench.core.floodBytes("flood") - before) /
        1024 /
        1024 /
        ((Date.now() - floodStarted) / 1000);
      const sorted = echoes.toSorted((a, b) => a - b);
      const reading = {
        rapidScenes,
        flood: summarize(floodReadings),
        floodMiBs: Math.round(floodMiBs * 10) / 10,
        echo: {
          p50: sorted[Math.floor(sorted.length / 2)],
          p95: sorted[Math.ceil(sorted.length * 0.95) - 1],
          n: echoes.length,
        },
      };
      writeFileSync(
        join(evidenceDir("SIGO-290"), "intent-and-flood.json"),
        JSON.stringify({ ...reading, echoes }, null, 2),
      );
      console.log("SIGO-290 意图与刷屏", JSON.stringify(reading));
      // Only the final intent renders: last frame is Space 2 with no mixed frames in between.
      expect(rapidScenes.at(-1)).toBe("b1");
      // Perf lane: no mixed frame in between, flood switches without intermediate frames, and echo p95 within the budget.
      if (perf) {
        expect(rapidScenes.filter((scene) => scene === "mid")).toEqual([]);
        for (const flooded of floodReadings) expect(flooded.intermediate).toEqual([]);
        expect(reading.echo.p95).toBeLessThan(50);
      }
    } finally {
      await workbench?.local.dispose();
      try {
        await workbench?.core.stop();
      } finally {
        if (workbench) rmSync(workbench.root, { recursive: true, force: true });
      }
    }
  });

/** Press a key once (synthesized on the focused input), wait for `expected` in renderer text, and return elapsed ms. */
function echo(page: Page, key: string, expected: string) {
  return page.evaluate(
    async ([key, expected]) => {
      const host = Reflect.get(window, "sigoTerminalScreen") as {
        screenText(element: Element): Promise<string | undefined>;
      };
      const input = document.activeElement;
      const marker = input
        ?.closest(".terminal-viewport")
        ?.querySelector("canvas[data-surface-pane]");
      if (!marker || !(input instanceof HTMLElement)) throw new Error("终端没有焦点");
      const begin = performance.now();
      const code = `Key${key.toUpperCase()}`;
      input.dispatchEvent(
        new KeyboardEvent("keydown", { key, code, bubbles: true, cancelable: true }),
      );
      input.dispatchEvent(
        new KeyboardEvent("keyup", { key, code, bubbles: true, cancelable: true }),
      );
      for (;;) {
        const text = await host.screenText(marker);
        if (text?.replaceAll("\n", "").includes(expected)) return performance.now() - begin;
        if (performance.now() - begin > 5000) throw new Error(`回显没出现：${expected}`);
        await new Promise((resolve) => requestAnimationFrame(resolve));
      }
    },
    [key, expected] as const,
  );
}
