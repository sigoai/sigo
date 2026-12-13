import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { evidenceDir, layoutRpc, startCore } from "./core-fixture.ts";
import { startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";
import { LANES, requirePerfLane } from "./perf-lane.ts";
import { decodePng } from "./png-pixels.ts";

// SIGO-286 (ADR-0028): When loopback pages use local presentation, a single canvas in the main stage renders all Panes, while cards and split dividers are positioned by the client layout engine.
// Isolated real core: each probe terminal draws a distinct color marker on row 2 (sceneMarkers); the relative offset between the canvas marker and the pane title
// must remain invariant in every frame -- any mismatch during divider drag, window resize, or split means title bar and terminal content are out of frame sync.
// Pane title bars are painted on the single canvas next to the panes (SIGO-303): the DOM title bar keeps layout and semantics only, its ink is transparent.
// PTY cols/rows trust only the probe.
// Rendering commits only on the main thread (ADR-0028); there is no render Worker in the page.
// SIGO-292: Run the same assertions again when forcing the WebGL2 backend (`sigo:debug:render-backend`), and count all GL contexts created across the page and Workers:
// single canvas, single context -- switching Tabs, splitting, or resizing creates no additional contexts.

test.setTimeout(240_000);

const hc = process.env.SIGO_TEST_HC;

// Frame-by-frame sampling requires real GPU compositing; headless Chromium falls back to software rendering (~100 ms+ per frame) by default.
test.use({
  launchOptions: {
    args: [
      "--enable-unsafe-webgpu",
      ...(process.platform === "darwin" ? ["--use-angle=metal"] : []),
      "--ignore-gpu-blocklist",
      "--enable-gpu",
    ],
  },
});

import {
  BACKGROUND_COLOR,
  cellBox,
  cellSize,
  close,
  expectedMarkers,
  markerColor,
  inkMismatch,
  inspectDividerLine,
  inspectFrames,
  intermediateFrames,
  markersOnScreen,
  newPaneBox,
  pane,
  paneGrid,
  PANES,
  recordChromeHandover,
  regionChange,
  sample,
  screenTexts,
  watchGpuContexts,
  type Box,
  type Sampling,
} from "./single-canvas-fixture.ts";

const BACKENDS = ["auto", "webgl2"] as const;

for (const backend of BACKENDS)
  for (const { perf, tag } of LANES) {
    const variant = backend === "webgl2" ? "main-webgl2" : "main";
    test(`单画布（${backend === "webgl2" ? "强制 WebGL2" : "WebGPU 优先"}）：多窗格同画布，拖分隔线、缩窗口、拆分逐帧采样，后台标签的终端跟着窗口改行列${tag}`, async ({
      page,
    }) => {
      test.skip(!hc, "需要 SIGO_TEST_HC：PTY 行列与色标要真实 core");
      requirePerfLane(perf);
      const root = mkdtempSync("/tmp/hb-canvas-");
      let core: Awaited<ReturnType<typeof startCore>> | undefined;
      let local: LocalEnvironment | undefined;
      const evidence = evidenceDir(backend === "webgl2" ? "SIGO-292" : "SIGO-286");
      try {
        core = await startCore(join(root, "core"), "c-a", undefined, {
          extraTerminals: ["c-b", "c-c", "c-d"],
          sceneMarkers: true,
        });
        const { probeExtra } = core;
        if (!probeExtra) throw new Error("隔离 core 没起额外终端");
        const probeBackground = () => probeExtra(2);
        const reply = await layoutRpc(core.socketPath, "doc.set", {
          version: 0,
          value: {
            spaces: [
              {
                id: "sp",
                name: "单画布",
                folder: "",
                tabs: [
                  {
                    id: "tab-a",
                    name: "分屏",
                    root: {
                      id: "col",
                      type: "column",
                      children: [
                        {
                          id: "row",
                          type: "row",
                          children: PANES.slice(0, 2).map(({ id, address }) => pane(id, address)),
                        },
                        pane(PANES[2].id, PANES[2].address),
                      ],
                    },
                  },
                  { id: "tab-b", name: "后台", root: pane("pd", "t10") },
                ],
              },
            ],
          },
        });
        expect(reply.result).toEqual({ version: 1 });
        local = await startLocalEnvironment({ root, coreSocket: core.socketPath });
        const gpuContexts = await watchGpuContexts(page);
        await page.addInitScript(recordChromeHandover);
        await page.addInitScript((backend) => {
          localStorage.setItem("sigo:debug:render-backend", backend);
        }, backend);
        await page.setViewportSize({ width: 1200, height: 800 });
        await local.signIn(page);
        await page.goto(local.href);
        await page
          .locator('[data-slot="sidebar-spaces"] [data-slot="space-row"]')
          .filter({ hasText: "单画布" })
          .click();
        const stage = page.locator(".workbench-stage");
        await expect(stage).toHaveAttribute("data-canvas-stage", "");
        if (backend === "webgl2")
          await expect(stage).toHaveAttribute("data-canvas-backend", "webgl2");
        await expect(page.locator('[data-slot="pane-card"]:visible')).toHaveCount(3);
        // The three visible Panes render the probe's first screen. Only the shown Tab has DOM (ADR-0049): the background Tab's
        // terminal stays mounted in the runtime with no card or placeholder canvas in the document.
        await expect
          .poll(async () => (await screenTexts(page)).filter((text) => text?.includes("KEYS[]")))
          .toHaveLength(3);
        await expect(page.locator('[data-slot="pane-card"]')).toHaveCount(3);
        await expect(page.locator(".workbench-tree")).toHaveCount(1);

        // Rendering commits on the main thread: page has only parse/channel workers and no render Worker (SIGO-282 A8).
        for (const worker of page.workers())
          expect(worker.url(), "页面里只应有本地 VT 的通道与解析 worker").toMatch(
            /\/(channel|parse)-worker-[^/]*\.js$/,
          );

        // Single canvas: main stage holds only one surface canvas plus transparent Pane placeholders, no per-Pane canvas.
        expect(await stage.locator("canvas[data-terminal-surface]").count()).toBe(1);
        expect(
          await stage
            .locator("canvas:not([data-terminal-surface]):not([data-surface-pane])")
            .count(),
        ).toBe(0);

        // Title bars come from the canvas (SIGO-303): once it shows them, the DOM title text is transparent, so the title ink sampled below is the canvas copy.
        await expect(stage).toHaveAttribute("data-canvas-chrome", "");
        // The switch is atomic: in the very task the canvas takes the title bars over, the DOM title ink is already transparent (no frame shows both).
        expect(
          await page.evaluate(
            () => (globalThis as unknown as { sigoChromeHandover?: string[] }).sigoChromeHandover,
          ),
          "DOM titles must already be transparent in the task the canvas takes the title bars over",
        ).toEqual(["0", "0", "0"]);
        expect(
          await page
            .locator('[data-slot="pane-card"]:visible [data-slot="pane-title"]')
            .evaluateAll((titles) => titles.map((title) => getComputedStyle(title).opacity)),
        ).toEqual(["0", "0", "0"]);
        // A theme switch repaints the canvas title bars: the backdrop pixel beside the title follows the card's new background (under Reduce Motion the
        // switch is a 0.01ms transition, so the repaint must wait for it to settle rather than snapshot the start value).
        const head = page
          .locator('[data-slot="pane-card"]:visible [data-slot="pane-card-head"]')
          .first();
        const backdrop = async () => {
          const box = await head.boundingBox();
          if (!box) throw new Error("量不到标题栏");
          const png = await page.screenshot({
            clip: {
              x: Math.round(box.x + box.width * 0.6),
              y: Math.round(box.y + 4),
              width: 1,
              height: 1,
            },
          });
          const card = await head.evaluate(
            (element) =>
              getComputedStyle(element.closest('[data-slot="pane-card"]')!).backgroundColor,
          );
          return { pixel: decodePng(png).at(0, 0), card };
        };
        for (const dark of [true, false]) {
          // Switch through the system color scheme the appearance store follows (theme "system"), not by toggling `.dark` behind its back.
          await page.emulateMedia({ colorScheme: dark ? "dark" : "light" });
          await expect(page.locator("html")).toHaveClass(dark ? /\bdark\b/ : /^(?!.*\bdark\b)/);
          await expect
            .poll(
              async () => {
                const { pixel, card } = await backdrop();
                const [r = -1, g = -1, b = -1] = card.match(/\d+/g)?.map(Number) ?? [];
                return close(pixel, [r, g, b]);
              },
              `${dark ? "dark" : "light"} 主题下画布标题栏底色应跟随卡片`,
            )
            .toBe(true);
        }

        // Screenshot check: all three Panes draw their markers on row 2 of their viewport grid origins (pixels match DOM geometry), while the background Tab draws nothing.
        const expected = await expectedMarkers(page);
        await expect
          .poll(() => markersOnScreen(page, [...PANES.map(({ color }) => color), BACKGROUND_COLOR]))
          .toEqual([...PANES.map(({ address }) => expected[address]), undefined]);
        await page.screenshot({ path: join(evidence, `single-canvas-${variant}.png`) });

        // Briefly switch to the other Tab (this device takes control of t10 at the Pane size), then switch back so t10 becomes a background-Tab terminal held by this device.
        const tabs = page.getByRole("region", { name: "Tab bar" });
        await tabs.getByRole("tab", { name: "后台" }).click();
        await expect(tabs.getByRole("tab", { name: "后台" })).toHaveAttribute(
          "aria-selected",
          "true",
        );
        await expect(page.locator('[data-slot="pane-card"]:visible')).toHaveCount(1);
        await expect
          .poll(async () => {
            const probe = (await probeBackground()).grid;
            return probe.join() === (await paneGrid(page, "c-d"))?.join();
          })
          .toBe(true);
        const initialBackground = (await probeBackground()).grid;
        await tabs.getByRole("tab", { name: "分屏" }).click();
        await expect(tabs.getByRole("tab", { name: "分屏" })).toHaveAttribute(
          "aria-selected",
          "true",
        );
        await expect(page.locator('[data-slot="pane-card"]:visible')).toHaveCount(3);
        await expect
          .poll(() => markersOnScreen(page, [...PANES.map(({ color }) => color), BACKGROUND_COLOR]))
          .toEqual([...PANES.map(({ address }) => expected[address]), undefined]);

        const readings: Record<string, Sampling> = {};

        // Drag the divider between left and right split Panes: DOM cards and canvas must move in the same frame at every step.
        let divider: Box | undefined;
        for (const handle of await page.getByRole("separator", { name: "Resize pane" }).all()) {
          const box = await handle.boundingBox();
          if (box && box.height > box.width && box.height > 50) divider = box;
        }
        if (!divider) throw new Error("找不到左右分屏的分隔线");
        const handle = { x: divider.x + divider.width / 2, y: divider.y + divider.height / 2 };
        const dragFrames = await sample(page, async () => {
          await page.mouse.move(handle.x, handle.y);
          await page.mouse.down();
          for (let step = 1; step <= 16; step++) {
            await page.mouse.move(handle.x - step * 12, handle.y);
            await page.waitForTimeout(32);
          }
          await page.mouse.up();
        });
        readings.drag = inspectFrames(dragFrames, "right");
        const accent = await page
          .getByRole("separator", { name: "Resize pane" })
          .first()
          .evaluate((element) => getComputedStyle(element, "::after").backgroundColor);
        const [ar = -1, ag = -1, ab = -1] = accent.match(/\d+/g)?.map(Number) ?? [];
        const dividerLine = inspectDividerLine(dragFrames, [ar, ag, ab]);
        // Design parity (SIGO-352): the canvas copy of the hovered accent line matches the DOM line it replaces pixel for pixel. Shoot the divider gap
        // (transparent on the canvas apart from the line) with the canvas line, then with the canvas hidden and the DOM line painted again.
        const gap = await page
          .getByRole("separator", { name: "Resize pane" })
          .evaluateAll((handles) => {
            const hovered = handles.find((handle) => handle.matches(":hover"));
            const rect = hovered?.getBoundingClientRect();
            return rect && { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
          });
        if (!gap) throw new Error("no hovered divider after the drag");
        const gapClip = {
          x: Math.round(gap.x),
          y: Math.round(gap.y + 40),
          width: Math.round(gap.width),
          height: Math.round(Math.min(200, gap.height - 80)),
        };
        const canvasLine = decodePng(
          await page.screenshot({
            clip: gapClip,
            path: join(evidence, `divider-line-${variant}-canvas.png`),
          }),
        );
        const showDomLine = (dom: boolean) =>
          page.evaluate((dom) => {
            const host = document.querySelector<HTMLElement>(".workbench-stage")!;
            const surface = host.querySelector<HTMLElement>("canvas[data-terminal-surface]")!;
            surface.style.visibility = dom ? "hidden" : "";
            if (dom) delete host.dataset.canvasChrome;
            else host.dataset.canvasChrome = "";
          }, dom);
        await showDomLine(true);
        const domLine = decodePng(
          await page.screenshot({
            clip: gapClip,
            path: join(evidence, `divider-line-${variant}-dom.png`),
          }),
        );
        await showDomLine(false);
        // Settle on the restored canvas before the next sampling (its first screencast frame repeats the last composited one).
        await expect
          .poll(async () =>
            (
              await markersOnScreen(
                page,
                PANES.map(({ color }) => color),
              )
            ).every(Boolean),
          )
          .toBe(true);
        let lineDiffer = 0;
        let lineInk = 0;
        for (let y = 0; y < domLine.height; y++)
          for (let x = 0; x < domLine.width; x++) {
            const [a, b] = [domLine.at(x, y), canvasLine.at(x, y)];
            if (close(a, [ar, ag, ab], 12)) lineInk += 1;
            if (a.some((value, index) => Math.abs(value - (b[index] ?? 0)) > 8)) lineDiffer += 1;
          }
        console.log(
          `SIGO-352 divider line canvas vs DOM (${variant})`,
          JSON.stringify({ clip: gapClip, lineInk, lineDiffer }),
        );
        expect(lineInk, "the DOM accent line shows in the divider gap").toBeGreaterThan(0);
        expect(lineDiffer, "canvas accent line pixels that differ from the DOM line").toBe(0);

        // Shrink the window.
        readings.resize = inspectFrames(
          await sample(page, async () => {
            for (let step = 1; step <= 10; step++) {
              await page.setViewportSize({ width: 1200 - step * 20, height: 800 - step * 12 });
              await page.waitForTimeout(40);
            }
          }),
          "right",
        );

        // After window resize, the background Tab's terminal PTY cols/rows also update without switching to it. Wait for a change settled for 1.5s (planned resize debounces 1s on geometry settle, SIGO-299)
        // before reading: waiting only for "any change" could catch transient values -- under heavy load a brief reconnect banner shrinks the main stage, or PTY momentarily reverts to core's default 200x120 during reconnect (SIGO-282 review C1).
        let seen = "";
        let since = 0;
        await expect
          .poll(
            async () => {
              const grid = (await probeBackground()).grid.join();
              if (grid !== seen) {
                seen = grid;
                since = Date.now();
              }
              return grid !== initialBackground.join() && Date.now() - since >= 1500;
            },
            { message: "后台标签终端的 PTY 行列应跟着窗口变并稳定下来", timeout: 15_000 },
          )
          .toBe(true);
        const backgroundAfter = (await probeBackground()).grid;

        // Split the focused Pane right (creates a new terminal). The new split nests inside the focused Pane's slot, so no existing grid origin moves,
        // and flat Pane rendering (SIGO-339) keeps every existing Pane mounted: each frame must still show all three markers at their settled spots.
        await page.getByRole("region", { name: "Terminal screen" }).first().click();
        // The Pane menu can cover probe markers and titles in the compositor frames.
        const apple = await page.evaluate(() => navigator.userAgent.includes("Macintosh"));
        const splitFrames = await sample(page, async () => {
          await page.keyboard.press(apple ? "Meta+d" : "Control+Shift+o");
          await expect(page.locator('[data-slot="pane-card"]:visible')).toHaveCount(4);
          await expect
            .poll(async () =>
              (
                await markersOnScreen(
                  page,
                  PANES.map(({ color }) => color),
                )
              ).every(Boolean),
            )
            .toBe(true);
        });
        readings.split = inspectFrames(splitFrames, "left");
        // Guard against a static capture: the new Pane's card must be absent from the first frame and drawn by the settled frame.
        const newCard = await newPaneBox(page);
        const splitChange = regionChange(splitFrames, newCard);

        // Switch to background Tab: canvas swaps scene to draw only it, with the grid already updated while in the background. Count intermediate switch frames: frames that are neither old scene
        // (3 markers, no background marker) nor new scene (only background marker).
        const switchFrames = await sample(page, async () => {
          await tabs.getByRole("tab", { name: "后台" }).click();
          await expect
            .poll(async () =>
              (await markersOnScreen(page, [PANES[0].color, BACKGROUND_COLOR])).map(Boolean),
            )
            .toEqual([false, true]);
        });
        const switching = intermediateFrames(switchFrames);
        expect(await paneGrid(page, "c-d")).toEqual(backgroundAfter);
        expect((await probeBackground()).grid).toEqual(backgroundAfter);

        const contexts = await gpuContexts();
        writeFileSync(
          join(evidence, `frames-${variant}.json`),
          JSON.stringify(
            {
              backend,
              initialBackground,
              backgroundAfter,
              readings,
              dividerLine,
              switching,
              contexts,
            },
            null,
            2,
          ),
        );
        console.log(`单画布切标签中间帧（${variant}）`, JSON.stringify(switching));
        console.log(`GPU 上下文（${variant}）`, JSON.stringify(contexts));
        // Perf lane: the frame-by-frame readings below (Tab switch, divider drag, resize, split) need a real GPU's frame pacing.
        if (perf) {
          // Tab switch has zero intermediate frames (SIGO-292 AC2): canvas and Tab tree swap scenes in the same task (SIGO-290 in-place presentation).
          expect(switching.intermediate, "切标签的中间帧").toEqual([]);
          expect(switching.target, "切标签后应采到新场景帧").toBeGreaterThan(0);
        }
        // Forced WebGL2: entire page (including render Worker) creates only one GL context, with no WebGPU context and no temporary probe contexts.
        if (backend === "webgl2") expect(contexts).toEqual(["webgl2"]);
        console.log(
          `SIGO-286 逐帧（${variant}）`,
          JSON.stringify(
            Object.fromEntries(
              Object.entries(readings).map(([key, { frames, positions, torn }]) => [
                key,
                { frames, positions, torn: torn.length },
              ]),
            ),
          ),
        );
        console.log(
          `SIGO-352 divider accent line per frame (${variant})`,
          JSON.stringify({ ...dividerLine, torn: dividerLine.torn.length }),
        );
        console.log(`SIGO-349 拆分新窗格区域变化（${variant}）`, JSON.stringify(splitChange));
        if (perf) {
          // The accent line is painted on the canvas next to the panes (SIGO-352): while dragging it moves on the same frame as the terminal content in every
          // sampled frame. With the line as DOM chrome above the canvas it trailed by a frame per step and covered the right Pane's content on that frame.
          expect(dividerLine.shown, "accent line frames sampled while dragging").toBeGreaterThan(5);
          expect(
            dividerLine.torn,
            "frames with the accent line off the canvas while dragging",
          ).toEqual([]);
          // Split (SIGO-349): existing markers never leave the canvas and never move, titles stay attached in every frame, and the capture spans the split.
          // Before SIGO-339 the split Pane remounted and its marker vanished for 2 frames; that blank was the only "movement" the old assertion saw.
          expect(readings.split.positions, "split 期间已有窗格的色标不应移动").toBe(1);
          expect(readings.split.torn, "split 期间每帧色标与标题都应在").toEqual([]);
          // The new card mostly shares the terminal background it replaces; its header and borders change ~5% of its box, a static capture changes none.
          expect(splitChange, "split 采样应覆盖拆分前后（新窗格区域应变化）").toBeGreaterThan(0.02);
          for (const [name, reading] of Object.entries(readings)) {
            if (name === "split") continue;
            // Drag and resize span multiple continuous positions.
            expect(reading.positions, `${name} 期间色标应移动`).toBeGreaterThan(2);
            // Same-frame sync (SIGO-303 AC1, SIGO-282 review B4): the DOM paints at least one frame after the canvas, so a DOM title trailed the terminal content by one
            // frame per step; with the title bar painted on the canvas next to its pane, no sampled frame may show the title offset from its pane.
            expect(reading.torn, `${name} 期间标题栏与窗格错位的帧`).toEqual([]);
          }
        }

        // Compare the first two rows and six columns of each split pane against an independent single-pane tab.
        // The same process supplies the probe marker. Matching cell sizes keep the pixel-class comparison valid.
        // Capture the split before replacing the reference layout; background tabs stop providing visible frames.
        await tabs.getByRole("tab", { name: "分屏" }).click();
        await expect
          .poll(async () =>
            (
              await markersOnScreen(
                page,
                PANES.map(({ color }) => color),
              )
            ).every(Boolean),
          )
          .toBe(true);
        const splits = [];
        for (const { address, name } of PANES) {
          const cell = await cellSize(page, address);
          const clip =
            cell &&
            (await cellBox(
              page,
              `.terminal-viewport[data-scene-address="${address}"]`,
              cell,
              6,
              2,
            ));
          const href = await page.getByRole("link", { name, exact: true }).getAttribute("href");
          if (!cell || !clip || !href) throw new Error(`Missing cells or a share link for ${name}`);
          const png = await page.screenshot({
            clip,
            path: join(evidence, `compare-${variant}-${name}-split.png`),
          });
          splits.push({ name, cell, href, png });
        }
        const { version } = (await layoutRpc(core.socketPath, "doc.get")).result;
        const referenceLayout = await layoutRpc(core.socketPath, "doc.set", {
          version,
          value: {
            spaces: [
              {
                id: "reference",
                name: "Reference",
                folder: "",
                tabs: PANES.map(({ address, id, name }) => ({ id, name, root: pane(id, address) })),
              },
            ],
          },
        });
        expect(referenceLayout.result).toEqual({ version: version + 1 });
        const comparisons: Record<string, unknown> = {};
        const reference = await page.context().newPage();
        try {
          for (const [index, { name, cell, href, png }] of splits.entries()) {
            await reference.goto(new URL(href, local.href).href);
            await expect(reference).toHaveURL(/space=reference/);
            const address = PANES[index]!.address;
            const alone = `.terminal-viewport[data-scene-address="${address}"]:visible`;
            await expect(reference.locator('[data-slot="pane-card"]:visible')).toHaveCount(1);
            await expect
              .poll(() =>
                reference
                  .locator(alone)
                  .locator("canvas[data-surface-pane]")
                  .evaluate(async (element) => {
                    const host = Reflect.get(window, "sigoTerminalScreen") as
                      | { screenText(element: Element): Promise<string | undefined> }
                      | undefined;
                    return host?.screenText(element);
                  }),
              )
              .toContain("KEYS[]");
            // The visible pane can paint the old PTY grid before attention resizes it to this tab.
            await expect
              .poll(() => cellSize(reference, address), { message: `${name} reference cell size` })
              .toEqual({
                width: expect.closeTo(cell.width, 0),
                height: expect.closeTo(cell.height, 0),
              });
            const clip = await cellBox(reference, alone, cell, 6, 2);
            if (!clip) throw new Error(`Could not measure the reference cells for ${name}`);
            const split = decodePng(png);
            // The reference pane may paint one frame later: poll until screenshots match.
            let reading: ReturnType<typeof inkMismatch> | undefined;
            await expect
              .poll(
                async () => {
                  const shot = await reference.screenshot({
                    clip,
                    path: join(evidence, `compare-${variant}-${name}-alone.png`),
                  });
                  reading = inkMismatch(split, decodePng(shot), markerColor(index));
                  return reading.ratio;
                },
                { message: `${name} split and reference panes should match` },
              )
              .toBeLessThan(0.02);
            comparisons[name] = reading;
          }
        } finally {
          await reference.close();
        }
        console.log(`SIGO-286 截图对照（${variant}）`, JSON.stringify(comparisons));
        writeFileSync(
          join(evidence, `compare-${variant}.json`),
          JSON.stringify(comparisons, null, 2),
        );
      } finally {
        await local?.dispose();
        try {
          await core?.stop();
        } finally {
          rmSync(root, { recursive: true, force: true });
        }
      }
    });
  }
