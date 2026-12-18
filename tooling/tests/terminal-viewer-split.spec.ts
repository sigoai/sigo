// Drag split dividers on the observing side while the writer independently observes real PTY grid and input.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type ElectronApplication, type Locator, type Page } from "@playwright/test";
import { z } from "zod";

import { terminalDirectorySchema } from "#test-fixtures/terminals-contract";

import { requireScreenText } from "./canvas-probes.ts";
import { captureScreen, cleanUp, layoutRpc, startCore } from "./core-fixture.ts";
import { launchDesktop } from "./desktop-fixture.ts";
import { runSigoCapture } from "./host-daemon-fixture.ts";
import {
  localOwnerFetch,
  startLocalEnvironment,
  type LocalEnvironment,
} from "./local-environment.ts";
import { seedTerminalKeyboardCalibration } from "./terminal-keyboard-fixture.ts";
import { seedTerminalSplit } from "./terminal-split-fixture.ts";

// Size requests from the writer's main thread to its channel worker (`take` or `resize`, ADR-0028), in send order.
async function recordWriterSizes(page: Page) {
  return page.evaluateHandle(() => {
    const sizes: { cols: number; rows: number }[] = [];
    for (const proto of [Worker.prototype, MessagePort.prototype]) {
      proto.postMessage = new Proxy(proto.postMessage, {
        apply(target, self, args) {
          const [message] = args;
          if (
            (message?.t === "resize" || message?.t === "take") &&
            typeof message.cols === "number"
          )
            sizes.push({ cols: message.cols, rows: message.rows });
          return Reflect.apply(target, self, args);
        },
      });
    }
    return sizes;
  });
}

async function picture(canvas: Locator) {
  return canvas.evaluate((el) => {
    const box = el.getBoundingClientRect();
    return { width: box.width, height: box.height };
  });
}

async function drag(
  page: Page,
  divider: Locator,
  canvas: Locator,
  vertical: boolean,
  socket: string,
) {
  const version = async () =>
    z.object({ version: z.number() }).parse((await layoutRpc(socket, "doc.get")).result).version;
  const panel = page.locator("[data-scene-layout]:visible");
  const previousVersion = await version();
  await expect(panel).toHaveAttribute("data-scene-layout", String(previousVersion));
  await expect(divider).not.toHaveAttribute("aria-disabled", "true");
  const line = await divider.boundingBox();
  if (!line) throw new Error("The split divider is not visible.");
  const x = line.x + line.width / 2;
  const y = line.y + line.height / 2;
  const sample = await picture(canvas);
  await page.mouse.move(x, y);
  await page.mouse.down();
  try {
    for (const [delta, steps] of [
      [-45, 8],
      [38, 1],
      [-16, 1],
    ] as const) {
      await page.mouse.move(x + (vertical ? 0 : delta), y + (vertical ? delta : 0), { steps });
      await expect
        .poll(async () => {
          const box = await divider.boundingBox();
          return box
            ? Math.abs(vertical ? box.y - line.y - delta : box.x - line.x - delta)
            : Infinity;
        })
        .toBeLessThan(2);
      expect(await picture(canvas)).toEqual(sample);
    }
  } finally {
    await page.mouse.up();
  }
  await expect.poll(version).toBeGreaterThan(previousVersion);
  // Core can save the edit before the viewer renders its pending state or applies the saved layout.
  // Wait for the applied version before checking that the next drag can start.
  const committedVersion = await version();
  await expect(panel).toHaveAttribute("data-scene-layout", String(committedVersion));
  await expect(divider).not.toHaveAttribute("aria-disabled", "true");
  await expect.poll(() => picture(canvas)).toEqual(sample);
  console.log("Viewer divider drag committed", {
    axis: vertical ? "y" : "x",
    previousVersion,
    committedVersion,
  });
}

async function checkMinimum(
  page: Page,
  divider: Locator,
  viewport: Locator,
  vertical: boolean,
  cell: number,
) {
  await expect(divider).not.toHaveAttribute("aria-disabled", "true");
  const line = await divider.boundingBox();
  if (!line) throw new Error("The split divider is not visible.");
  const x = line.x + line.width / 2;
  const y = line.y + line.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  try {
    await page.mouse.move(vertical ? x : 0, vertical ? 0 : y);
    // Confirm the pane shrank before testing its minimum.
    await expect
      .poll(async () => {
        const box = await divider.boundingBox();
        return box ? (vertical ? box.y - line.y : box.x - line.x) : Infinity;
      })
      .toBeLessThan(0);
    const available = await viewport.evaluate((el, vertical) => {
      const content = el.firstElementChild;
      if (!content) throw new Error("缺少滚动内容区");
      const style = getComputedStyle(content);
      return vertical
        ? el.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom)
        : el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    }, vertical);
    expect(available).toBeGreaterThanOrEqual(2 * cell - 1);
  } finally {
    await page.mouse.move(x, y);
    await page.mouse.up();
  }
}

for (const desktop of [false, true]) {
  test(`查看端横竖拖动维持原字号、固定适配比例和真实 PTY ${desktop ? "@desktop" : "Web"}`, async ({
    page,
    browser,
  }, info) => {
    test.skip(
      !process.env.SIGO_TEST_HC || (desktop && process.env.SIGO_TEST_DESKTOP !== "1"),
      "需要隔离 core 和对应平台",
    );
    test.setTimeout(90_000);
    const root = mkdtempSync("/tmp/sigo-viewer-split-");
    mkdirSync(join(root, "herdr-core"));
    const socket = join(root, "herdr-core", "default.sock");
    let core: Awaited<ReturnType<typeof startCore>> | undefined;
    let local: LocalEnvironment | undefined;
    let app: ElectronApplication | undefined;
    const writer = await browser.newPage({ viewport: { width: 1800, height: 1100 } });
    writer.setDefaultTimeout(10_000);
    try {
      core = await startCore(join(root, "core"), "viewport-probe", socket, {
        mode: "history-keys",
        extraTerminals: ["right", "bottom"],
      });
      const { probe } = core;
      const [right, bottom] = core.extraAddresses;
      if (!right || !bottom) throw new Error("未能创建相邻终端");
      await seedTerminalSplit(socket, right, bottom, { writerSpace: true });
      let viewer = page;
      if (desktop) {
        app = await launchDesktop(root, undefined, { env: { HC_SOCKET: socket } });
        viewer = await app.firstWindow();
        viewer.setDefaultTimeout(10_000);
        await expect(viewer.getByRole("separator").first()).toBeVisible();
        const opened = JSON.parse(
          runSigoCapture({ PATH: process.env.PATH, SIGO_STATE_DIR: join(root, "state") }, [
            "open",
            "--print",
            "--json",
          ]).stdout,
        ) as { url?: string };
        if (!opened.url)
          throw new Error("Desktop Host daemon did not return a Local workbench URL.");
        const url = new URL(opened.url);
        await seedTerminalKeyboardCalibration(writer, url.origin);
        await writer.goto(url.href);
      } else {
        local = await startLocalEnvironment({ root, coreSocket: socket });
        await local.signIn(viewer);
        await viewer.goto(local.href);
        await local.signIn(writer);
        await writer.goto(local.href);
      }
      // The writer's dedicated Space keeps its probe independent of the observing Space's split ratios.
      await expect(writer.getByRole("separator").first()).toBeVisible();
      const directoryOwner = local
        ? await local.owner()
        : await localOwnerFetch(join(root, "state"), writer.url());
      const directoryResponse = await directoryOwner("/api/terminals");
      expect(directoryResponse.status).toBe(200);
      const directory = terminalDirectorySchema.parse(await directoryResponse.json());
      const target = directory.cores.find((core) =>
        core.terminals.some((terminal) => terminal.terminalId === "t7"),
      );
      if (!target) throw new Error("未找到隔离探针终端");
      const writerBookmark = new URL(
        `/computers/${directory.environmentId}/terminals/${target.coreId}/t7`,
        writer.url(),
      );
      writerBookmark.searchParams.set("core", target.coreId);
      writerBookmark.searchParams.set("space", "writer");
      await writer.goto(writerBookmark.href);
      const input = writer.locator('.terminal-viewport[data-scene-address="t7"]:visible textarea');
      await expect(input).toBeFocused();
      await input.fill("q");
      await expect.poll(async () => (await probe()).keys).toBe("71");
      const before = await probe();
      const sample = viewer.locator('[data-layout-pane="sample"]');
      const horizontal = viewer.locator('[role="separator"][data-layout-split="rows"]');
      const canvas = sample.locator("canvas").first();
      const output = sample.getByRole("region", { name: "Terminal screen" });
      const fit = sample.getByRole("button", { name: "Fit view", exact: true });
      const original = sample.getByRole("button", { name: "Actual size", exact: true });
      await expect(fit).toBeVisible();
      const originalPicture = await picture(canvas);
      const vertical = viewer.locator('[role="separator"][data-layout-split="columns"]');
      await requireScreenText(viewer);
      const readScreen = await captureScreen(viewer);
      await output.evaluate((el) => {
        el.scrollTop = 0;
      });
      await expect.poll(() => readScreen(canvas)).toMatch(/HISTORY-\d{3}/);
      const anchor = (await readScreen(canvas)).match(/HISTORY-\d{3}/)?.[0];
      if (!anchor) throw new Error("缺少可定位的历史行");
      await drag(viewer, horizontal, canvas, false, socket);
      await drag(viewer, vertical, canvas, true, socket);
      await expect.poll(() => readScreen(canvas)).toContain(anchor);
      await sample.getByRole("button", { name: "Jump to latest", exact: true }).click();
      await output.evaluate((el) => {
        el.scrollLeft = 100;
      });
      await expect.poll(() => output.evaluate((el) => el.scrollLeft)).toBe(100);
      const chromeSize = () =>
        output.evaluate((el) => {
          const leaf = el.parentElement;
          if (!leaf) throw new Error("未找到终端显示操作容器");
          const pane = leaf.getBoundingClientRect();
          const view = el.getBoundingClientRect();
          return [Math.round(pane.width - view.width), Math.round(pane.height - view.height)];
        });
      const area = await chromeSize();
      await fit.click();
      expect(await chromeSize()).toEqual(area);
      await expect
        .poll(async () => (await picture(canvas)).width)
        .toBeLessThan(originalPicture.width);
      await drag(viewer, horizontal, canvas, false, socket);
      await drag(viewer, vertical, canvas, true, socket);
      const bottomGap = () =>
        output.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop);
      await expect.poll(bottomGap).toBeLessThan(1);
      await viewer.screenshot({ path: info.outputPath("查看端完整画面.png") });
      await original.click();
      await expect.poll(() => picture(canvas)).toEqual(originalPicture);
      await checkMinimum(viewer, horizontal, output, false, originalPicture.width / before.grid[0]);
      await checkMinimum(viewer, vertical, output, true, originalPicture.height / before.grid[1]);
      expect(await probe()).toEqual(before);
      await input.fill("n");
      await expect.poll(() => readScreen(canvas)).toContain("KEYS[716e]");
      await expect.poll(bottomGap).toBeLessThan(1);
      await fit.click();
      await viewer.reload();
      await expect(original).toHaveCount(0);
      await expect(canvas).toBeVisible();
      await expect
        .poll(() =>
          canvas.evaluate((el) => Math.abs(el.getBoundingClientRect().width - el.clientWidth)),
        )
        .toBeLessThan(1);
      console.log("查看端横竖拖动与缩放前后的真实 PTY", before);
      await sample.getByRole("textbox", { name: "Terminal input" }).fill("m");
      await expect.poll(async () => (await probe()).keys).toBe("716e6d");
      const localGrid = (await probe()).grid;
      await expect(horizontal).not.toHaveAttribute("aria-disabled", "true");
      const line = await horizontal.boundingBox();
      if (!line) throw new Error("分隔线不可见");
      const x = line.x + line.width / 2;
      const y = line.y + line.height / 2;
      await viewer.mouse.move(x, y);
      await viewer.mouse.down();
      let taken;
      try {
        await viewer.mouse.move(x + 50, y, { steps: 8 });
        await expect.poll(async () => (await probe()).grid[0]).toBeGreaterThan(localGrid[0]);
        const writerSizes = await recordWriterSizes(writer);
        await input.fill("q");
        await expect.poll(async () => (await probe()).keys).toBe("716e6d71");
        await expect.poll(async () => (await probe()).grid[0]).toBeGreaterThan(localGrid[0] * 2);
        // The writer types while its "another pane typed" banner still shortens its pane, so it takes control at that height and resizes
        // once more when the banner clears (SIGO-364). Wait for that last size before recording what the viewer's drag must not change.
        await expect(writer.locator('[data-slot="pane-takeover"]')).toHaveCount(0);
        await writer.evaluate(
          () =>
            new Promise<void>((resolve) =>
              requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
            ),
        );
        const settled = (await writerSizes.jsonValue()).at(-1);
        if (!settled) throw new Error("The writer sent no size when taking control.");
        await expect.poll(async () => (await probe()).grid).toEqual([settled.cols, settled.rows]);
        taken = await probe();
        await viewer.mouse.move(x - 50, y, { steps: 12 });
      } finally {
        await viewer.mouse.up();
      }
      await expect(fit).toBeVisible();
      await expect(horizontal).not.toHaveAttribute("aria-disabled", "true");
      expect(await probe()).toEqual(taken);
    } finally {
      await cleanUp(
        () => writer.close(),
        () => app?.close(),
        () => local?.dispose(),
        () => core?.stop(),
        () => rmSync(root, { recursive: true, force: true }),
      );
    }
  });
}
