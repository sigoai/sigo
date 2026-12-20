// Terminal has a single vertical scroll region: scroll continuously through history and current screen; local display modes neither resize PTY nor send input.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import {
  captureScreen,
  cleanUp,
  evidenceDir,
  layoutRpc,
  readProbe,
  seedSinglePaneSpace,
  startCore,
} from "./core-fixture.ts";
import { recordDesignShot } from "./design-shot.ts";
import { localTakes, startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";
import { decodePng } from "./png-pixels.ts";
import { takeFromOtherViewer, watchControl, type RecordsChannel } from "./records-channel.ts";

test.setTimeout(90_000);

async function open(local: LocalEnvironment, page: Page) {
  await local.signIn(page);
  await page.goto(local.href);
  await page.getByRole("link", { name: "viewport-probe" }).click();
  await expect(
    page.getByRole("region", { name: "Terminal screen" }).locator("canvas"),
  ).toBeVisible();
}

test("extends an alternate screen background through the viewport edges and restores the shell surface", async ({
  page,
}) => {
  test.skip(
    Boolean(process.env.SIGO_TEST_HC),
    "Requires deterministic VT output from the fixture.",
  );
  const root = mkdtempSync("/tmp/sigo-vp-edge-");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let local: LocalEnvironment | undefined;
  try {
    core = await startCore(join(root, "core"), "viewport-probe");
    await seedSinglePaneSpace(core.socketPath);
    const { writeOutput } = core;
    if (!writeOutput) throw new Error("Expected a core fixture that accepts VT output.");
    local = await startLocalEnvironment({ root, coreSocket: core.socketPath });
    const screen = await captureScreen(page);
    await page.emulateMedia({ colorScheme: "dark" });
    await open(local, page);
    await page.getByRole("textbox", { name: "Terminal input" }).fill("z");
    await expect.poll(screen).toContain("KEYS[7a]");

    const viewport = page.getByRole("region", { name: "Terminal screen" });
    const edgePixels = async () => {
      const { width, height, at } = decodePng(await viewport.screenshot({ scale: "css" }));
      const x = Math.floor(width / 2);
      const y = Math.floor(height / 2);
      // Native scrollbar gutters (classic scrollbars on Linux) sit outside the canvas; sample the surface edge inside them.
      const gutter = await viewport.evaluate((element) => {
        if (!(element instanceof HTMLElement)) return 0;
        const style = getComputedStyle(element);
        const borders =
          Number.parseFloat(style.borderLeftWidth) + Number.parseFloat(style.borderRightWidth);
        return element.offsetWidth - element.clientWidth - borders;
      });
      return [at(x, 3), at(3, y), at(width - Math.max(4, gutter + 4), y), at(x, height - 4)];
    };
    const shell = await edgePixels();
    const blue = Array.from({ length: 4 }, () => [40, 44, 52]);
    const probe = core.probe;
    const paint = ([cols, rows]: [number, number], label: string) =>
      "\x1b[48;2;40;44;52m" +
      Array.from({ length: rows }, (_, i) => `\x1b[${i + 1};1H${" ".repeat(cols)}`).join("") +
      `\x1b[H${label}\x1b[0m`;
    const { grid } = await probe();
    writeOutput("\x1b[?1049h" + paint(grid, "ALT BACKGROUND"));
    await expect.poll(screen).toContain("ALT BACKGROUND");
    await expect.poll(edgePixels).toEqual(blue);
    await recordDesignShot(viewport, {
      board: "TerminalViewport",
      state: { state: "alternate" },
      theme: "dark",
    });

    const size = page.viewportSize();
    if (!size) throw new Error("Expected a browser viewport.");
    await page.setViewportSize({ ...size, width: size.width - 83, height: size.height - 57 });
    let resized = grid;
    let stable = 0;
    await expect
      .poll(
        async () => {
          const next = (await probe()).grid;
          if (next[0] === grid[0] && next[1] === grid[1]) return false;
          const visible = await page
            .getByLabel(`${next[0]} columns, ${next[1]} rows`)
            .isVisible()
            .catch(() => false);
          if (!visible) return false;
          stable = resized[0] === next[0] && resized[1] === next[1] ? stable + 1 : 0;
          resized = next;
          return stable >= 2;
        },
        { intervals: [200] },
      )
      .toBe(true);
    await expect(page.getByLabel(`${resized[0]} columns, ${resized[1]} rows`)).toBeVisible();
    await expect.poll(screen).toContain("KEYS[7a]");
    writeOutput(paint(resized, "RESIZED BACKGROUND"));
    await expect.poll(screen).toContain("RESIZED BACKGROUND");
    await expect.poll(edgePixels).toEqual(blue);

    writeOutput("\x1b[2J\x1b[H\x1b[48;2;105;82;77m \x1b[0mMIXED EDGE");
    await expect.poll(screen).toContain("MIXED EDGE");
    await expect.poll(edgePixels).toEqual(shell);

    writeOutput(paint(resized, "ALT BACKGROUND"));
    await expect.poll(edgePixels).toEqual(blue);
    writeOutput("\x1b[?1049l");
    await expect.poll(screen).toContain("KEYS[7a]");
    await expect.poll(edgePixels).toEqual(shell);
  } finally {
    await cleanUp(
      () => local?.dispose(),
      () => core?.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});

test("单一滚动区域连续回看历史，新输出保留阅读位置，回到最新后恢复跟随", async ({ page }) => {
  test.skip(
    Boolean(process.env.SIGO_TEST_HC),
    "本地滚动场景用协议夹具注入确定的历史；真实 PTY 由适配场景验收。",
  );
  const root = mkdtempSync("/tmp/sigo-vp-history-");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let local: LocalEnvironment | undefined;
  try {
    core = await startCore(join(root, "core"), "viewport-probe");
    await seedSinglePaneSpace(core.socketPath);
    if (!core.writeOutput) throw new Error("历史注入需要协议夹具。");
    local = await startLocalEnvironment({ root, coreSocket: core.socketPath });
    const screen = await captureScreen(page);
    await open(local, page);
    await expect.poll(async () => (await localTakes(page)).length).toBe(1);
    // Complete initial size confirmation before injecting content so the fixture's resize redraw does not clear deterministic history.
    await page.getByRole("textbox", { name: "Terminal input" }).fill("z");
    await expect.poll(screen).toContain("KEYS[7a]");
    core.writeOutput(
      "\x1b[2J\x1b[H" +
        Array.from({ length: 120 }, (_, i) => `HISTORY-${String(i).padStart(3, "0")}`).join("\r\n"),
    );
    await expect.poll(screen).toContain("HISTORY-119");
    const {
      grid: [, rows],
    } = await core.probe();
    const output = page.getByRole("region", { name: "Terminal screen" });
    // Neither takes control nor sends input: both data-channel take counts from this page and bytes received by PTY stay unchanged.
    const mutations = async () => ({
      takes: (await localTakes(page)).length,
      keys: (await core!.probe()).keys,
    });
    const before = await mutations();
    const dimensions = await output.evaluate((element) => ({
      width: element.clientWidth,
      height: element.clientHeight,
    }));
    const box = await output.boundingBox();
    if (!box) throw new Error("终端视口没有布局。");
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, -100_000);
    await expect.poll(screen).toContain("HISTORY-000");
    await expect(page.getByRole("button", { name: "Jump to latest", exact: true })).toBeVisible();
    const reading = await output.evaluate((element) => element.scrollTop);
    core.writeOutput("\r\nNEW-OUTPUT");
    await expect.poll(() => output.evaluate((element) => element.scrollTop)).toBe(reading);
    expect(await screen()).toContain("HISTORY-000");
    expect(
      await output.evaluate((element) => ({
        width: element.clientWidth,
        height: element.clientHeight,
      })),
    ).toEqual(dimensions);
    await page.getByRole("button", { name: "Jump to latest", exact: true }).click();
    await expect.poll(screen).toContain("NEW-OUTPUT");
    core.writeOutput("\r\nFOLLOWING");
    await expect.poll(screen).toContain("FOLLOWING");
    await expect(page.getByRole("button", { name: "Jump to latest", exact: true })).toHaveCount(0);
    // The first visit cached a partial history page. New output moves two more rows into that same page.
    await page.mouse.wheel(0, -Math.floor(dimensions.height / 2));
    const latest = page.getByRole("button", { name: "Jump to latest", exact: true });
    await expect(latest).toBeVisible();
    const appendedHistory = `HISTORY-${String(120 - rows + 1).padStart(3, "0")}`;
    await expect.poll(screen).toContain(appendedHistory);
    await latest.click();
    await expect.poll(screen).toContain("FOLLOWING");
    // Simulate the gap where the compositor has already scrolled to newly added history before the page handles scroll; measure canvas position inside viewport directly.
    const displacement = await output.evaluate((element) => {
      const content = element.querySelector<HTMLElement>(".terminal-scroll-content")!;
      const canvas = element.querySelector("canvas")!;
      const height = content.style.height;
      const top = element.scrollTop;
      const before = canvas.getBoundingClientRect().top;
      content.style.height = `${content.offsetHeight + 320}px`;
      element.scrollTop = top + 320;
      const moved = canvas.getBoundingClientRect().top - before;
      content.style.height = height;
      element.scrollTop = top;
      return moved;
    });
    expect(Math.abs(displacement)).toBeLessThan(1);
    expect(await mutations()).toEqual(before);
    mkdirSync(".scratch/terminal-viewport", { recursive: true });
    await page.screenshot({ path: ".scratch/terminal-viewport/history-latest.png" });

    core.writeOutput("\x1b[>5u\r\nINLINE-ENHANCED");
    await expect.poll(screen).toContain("INLINE-ENHANCED");
    await page.mouse.wheel(0, -100_000);
    await expect.poll(screen).toContain("HISTORY-010");
    await expect(page.getByRole("button", { name: "Jump to latest", exact: true })).toBeVisible();
    expect(await mutations()).toEqual(before);
    await page.screenshot({ path: join(evidenceDir("SIGO-232"), "web-inline-history.png") });
  } finally {
    await local?.dispose();
    try {
      await core?.stop();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test("持有端缩窄列数后，正在读的唯一历史内容仍在首行", async ({ page }) => {
  test.skip(Boolean(process.env.SIGO_TEST_HC), "协议夹具注入固定长度的可重排行。");
  const root = mkdtempSync("/tmp/sigo-vp-reflow-");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let local: LocalEnvironment | undefined;
  let writer: RecordsChannel | undefined;
  try {
    core = await startCore(join(root, "core"), "viewport-probe");
    await seedSinglePaneSpace(core.socketPath);
    const { probe, writeOutput } = core;
    if (!writeOutput) throw new Error("History reflow requires the protocol fixture.");
    local = await startLocalEnvironment({ root, coreSocket: core.socketPath });
    const screen = await captureScreen(page);
    await open(local, page);
    await page.getByRole("textbox", { name: "Terminal input" }).fill("z");
    await expect.poll(screen).toContain("KEYS[7a]");
    writeOutput(
      "\x1b[2J\x1b[H" +
        Array.from(
          { length: 100 },
          (_, i) => `ROW-${String(i).padStart(3, "0")} ${"x".repeat(65)}`,
        ).join("\r\n"),
    );
    await expect.poll(screen).toContain("ROW-099");
    const output = page.getByRole("region", { name: "Terminal screen" });
    const firstRow = async () => (await screen()).match(/^ROW-\d{3}/u)?.[0];
    await expect
      .poll(() => output.evaluate((element) => element.scrollHeight - element.clientHeight))
      .toBeGreaterThan(0);
    await output.evaluate((element) => {
      element.scrollTop = Math.floor((element.scrollHeight - element.clientHeight) / 2);
    });
    await expect.poll(firstRow).toMatch(/^ROW-0[2-5]\d$/u);
    const first = await firstRow();
    if (!first) throw new Error("Expected a visible numbered history row.");
    // Wait until the scrolled history lines have synced into the main-thread view (which runs
    // historySynced() -> rememberReading()) before narrowing the PTY from another viewer.
    await expect(
      output.getByRole("list", { name: "Terminal output" }).getByRole("listitem").first(),
    ).toContainText(first);
    // Take control at a known grid through a second data channel so the reader cannot resize it back.
    const takeover = await takeFromOtherViewer(page, "t7", { cols: 42, rows: 25 });
    writer = takeover.channel;
    expect(takeover.control.owner).toBe("self");
    await expect.poll(async () => (await probe()).grid).toEqual([42, 25]);
    await expect(page.getByLabel("42 columns, 25 rows")).toBeVisible();
    await expect.poll(async () => (await screen()).split("\n")[1]).toMatch(/^x+$/u);
    await expect.poll(firstRow).toBe(first);
  } finally {
    await cleanUp(
      () => writer?.close(),
      () => local?.dispose(),
      () => core?.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});

test("查看大画面默认原字号，完整画面固定适配时的比例，不接管也不改 PTY", async ({
  page,
  browser,
}) => {
  const root = mkdtempSync("/tmp/sigo-vp-fit-");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let local: LocalEnvironment | undefined;
  let other: Page | undefined;
  try {
    core = await startCore(join(root, "core"), "viewport-probe");
    await seedSinglePaneSpace(core.socketPath);
    local = await startLocalEnvironment({ root, coreSocket: core.socketPath });
    await open(local, page);
    other = await browser.newPage({ viewport: { width: 2200, height: 1300 } });
    await open(local, other);
    const otherPage = other;
    await expect.poll(async () => (await localTakes(otherPage)).length).toBe(1);
    const fit = page.getByRole("button", { name: "Fit view", exact: true });
    await expect(fit).toBeVisible();
    const output = page.getByRole("region", { name: "Terminal screen" });
    const gridLabel = page.locator("[data-slot=pane-grid]");
    const read = () => (core?.monitor ? readProbe(core.monitor) : core!.probe());
    const latest = (await localTakes(other)).at(-1);
    if (!latest) throw new Error("没有接管。");
    const grid = { cols: latest.cols, rows: latest.rows };
    await expect.poll(async () => (await read()).grid).toEqual([grid.cols, grid.rows]);
    await expect(gridLabel).toHaveText(`${grid.cols}×${grid.rows}`);
    const before = await read();
    // Neither takes control nor sends input: both data-channel take counts from this page and bytes received by PTY stay unchanged.
    const mutations = async () => ({
      takes: (await localTakes(page)).length,
      keys: (await core!.probe()).keys,
    });
    const requests = await mutations();
    const canvas = output.locator("canvas").first();
    const pictureWidth = () => canvas.evaluate((el) => el.getBoundingClientRect().width);
    await expect
      .poll(() => output.evaluate((el) => el.scrollWidth - el.clientWidth))
      .toBeGreaterThan(0);
    const originalWidth = await pictureWidth();
    await output.evaluate((el) => el.scrollTo(100, 0));
    await expect.poll(() => output.evaluate((el) => el.scrollLeft)).toBe(100);
    await fit.click();
    // New grid screen and browser layout commit separately; a single layout read must satisfy full fit on both axes at once.
    await expect
      .poll(() =>
        output.evaluate((viewport) => {
          const canvas = viewport.querySelector("canvas");
          const picture = canvas?.getBoundingClientRect();
          const bounds = viewport.getBoundingClientRect();
          return (
            !!picture &&
            picture.height > 0 &&
            picture.width > 0 &&
            picture.height <= bounds.height &&
            picture.width <= bounds.width &&
            viewport.scrollWidth === viewport.clientWidth
          );
        }),
      )
      .toBe(true);
    const fittedWidth = await pictureWidth();
    expect(fittedWidth).toBeLessThan(originalWidth);
    await page.setViewportSize({ width: 900, height: 600 });
    await expect
      .poll(() => output.evaluate((el) => el.scrollWidth - el.clientWidth))
      .toBeGreaterThan(0);
    expect(await pictureWidth()).toBe(fittedWidth);
    await fit.click();
    await expect.poll(pictureWidth).toBeLessThan(fittedWidth);
    await page.getByRole("button", { name: "Actual size", exact: true }).click();
    await expect.poll(pictureWidth).toBe(originalWidth);
    expect(await mutations()).toEqual(requests);
    expect(await read()).toEqual(before);
    console.log("本地适配前后探针", before, await read());
    mkdirSync(".scratch/terminal-viewport", { recursive: true });
    await page.screenshot({ path: ".scratch/terminal-viewport/fit.png" });
    // Observer takes control again; once real PTY and visible grid switch to this side's size, cells return to actual font size.
    await fit.click();
    await expect(page.getByRole("button", { name: "Actual size", exact: true })).toBeVisible();
    await page.getByRole("textbox", { name: "Terminal input" }).fill("z");
    await expect.poll(async () => (await read()).keys).toContain("7a");
    await expect(page.getByRole("button", { name: "Actual size", exact: true })).toHaveCount(0);
    // A takeover can shrink the columns before the final row count arrives. Read the current grid
    // on each poll so the label and actual-size cells are checked against the same dimensions.
    await expect
      .poll(async () => {
        const [cols, rows] = (await read()).grid;
        const labels = await gridLabel.allTextContents();
        return {
          columnsShrank: cols < grid.cols,
          labelMatches: labels.length === 1 && labels[0] === `${cols}×${rows}`,
          cellWidthMatches:
            Math.abs((await pictureWidth()) / cols - originalWidth / grid.cols) < 0.1,
        };
      })
      .toEqual({ columnsShrank: true, labelMatches: true, cellWidthMatches: true });
  } finally {
    await other?.close();
    await local?.dispose();
    try {
      await core?.stop();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test("查看者增大窗格字号后可恢复跟随外观，操作者和共享布局保持原样", async ({
  page,
  browser,
}, testInfo) => {
  test.skip(!process.env.SIGO_TEST_HC, "字号对照需要真实隔离 PTY 和共享布局文档。");
  const root = mkdtempSync("/tmp/sigo-font-viewer-");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let local: LocalEnvironment | undefined;
  let other: Page | undefined;
  let control: Awaited<ReturnType<typeof watchControl>> | undefined;
  try {
    core = await startCore(join(root, "core"), "viewport-probe", undefined, {
      mode: "history-keys",
    });
    const { probe: read, socketPath } = core;
    await seedSinglePaneSpace(socketPath);
    const layout = async () => (await layoutRpc(socketPath, "doc.get")).result;
    const environment = await startLocalEnvironment({ root, coreSocket: socketPath });
    local = environment;
    const openWorkbench = async (viewer: Page) => {
      await environment.signIn(viewer);
      await viewer.goto(environment.href);
      await expect(viewer.getByRole("button", { name: "Pane menu" })).toBeVisible();
    };
    await openWorkbench(page);
    other = await browser.newPage({ viewport: { width: 1480, height: 950 } });
    await openWorkbench(other);
    const output = (viewer: Page) => viewer.getByRole("region", { name: "Terminal screen" });
    const writerViewport = output(other);
    const writerLatest = other.getByRole("button", { name: "Jump to latest" });
    const writerViewState = async () => ({
      ...(await writerViewport.evaluate((element) => ({
        top: element.scrollTop,
        bottomGap: element.scrollHeight - element.clientHeight - element.scrollTop,
      }))),
      reviewing: await writerLatest.isVisible(),
    });
    const writer = other.getByRole("textbox", { name: "Terminal input" });
    await writerViewport.press("Enter");
    await expect(writer).toBeFocused();
    await writer.fill("a");
    await expect.poll(async () => (await read()).keys).toBe("61");

    // PTY input can arrive before the writer's initial history reaches the viewport.
    // Wait until the writer follows a populated scrollback to the bottom before testing the viewer.
    await expect
      .poll(async () => {
        const { top, bottomGap, reviewing } = await writerViewState();
        return top > 0 && bottomGap < 1 && !reviewing;
      })
      .toBe(true);
    control = await watchControl(page, "t7");
    const controlBefore = control.current();
    expect(controlBefore.owner).toBe("other");
    expect(controlBefore.holder).toBeDefined();
    const before = await read();
    const writerBefore = await writerViewState();
    const documentBefore = await layout();
    expect(documentBefore?.value).toBeDefined();
    const mutations = async () => ({
      takes: (await localTakes(page)).length,
      keys: (await read()).keys,
    });
    const requestsBefore = await mutations();
    const openFontMenu = async () => {
      await page.getByRole("button", { name: "Pane menu" }).click();
      await page.getByRole("menuitem", { name: "Font size", exact: true }).hover();
    };

    await expect(output(page)).toHaveAttribute("data-scene-font-size", "14");
    await openFontMenu();
    await page.getByRole("menuitem", { name: "Increase terminal font size" }).click();
    await expect(output(page)).toHaveAttribute("data-scene-font-size", "15");
    await expect(output(other)).toHaveAttribute("data-scene-font-size", "14");
    await openFontMenu();
    await page.getByRole("menuitem", { name: "Follow appearance (14 px)" }).click();
    await expect(output(page)).toHaveAttribute("data-scene-font-size", "14");
    // Local history review stays on the viewer: pointer hover and wheel never claim input ownership or resize the PTY.
    const viewerBox = await output(page).boundingBox();
    if (!viewerBox) throw new Error("Expected a laid-out viewer terminal.");
    await page.mouse.move(viewerBox.x + viewerBox.width / 2, viewerBox.y + viewerBox.height / 2);
    await page.mouse.wheel(0, -1_000);
    await expect(page.getByRole("button", { name: "Jump to latest" })).toBeVisible();
    await expect.poll(writerViewState).toEqual(writerBefore);
    await output(page).screenshot({ path: testInfo.outputPath("viewer-history.png") });
    expect(await mutations()).toEqual(requestsBefore);
    expect(control.current()).toEqual(controlBefore);
    expect(await read()).toEqual(before);
    expect(await layout()).toEqual(documentBefore);
    console.log("Writer viewport and control before and after viewer review", {
      viewportBefore: writerBefore,
      viewportAfter: await writerViewState(),
      controlBefore: { owner: controlBefore.owner, epoch: controlBefore.epoch },
      controlAfter: { owner: control.current().owner, epoch: control.current().epoch },
    });

    await writer.fill("b");
    await expect.poll(read).toEqual({ ...before, keys: "6162" });
    console.log("Writer PTY before viewer review and after writer input", before, await read());

    const settingsLocation = new URL(page.url());
    settingsLocation.searchParams.set("settings", "appearance");
    await page.goto(settingsLocation.href);
    const slider = page.getByRole("slider", { name: "Terminal font size" });
    await slider.press("ArrowRight");
    await expect(slider).toHaveAttribute("aria-valuenow", "15");
    await page.getByRole("button", { name: "Close settings" }).click();
    await expect(output(page)).toHaveAttribute("data-scene-font-size", "15");
    await expect(output(other)).toHaveAttribute("data-scene-font-size", "14");
  } finally {
    await cleanUp(
      () => control?.close(),
      () => other?.close(),
      () => local?.dispose(),
      () => core?.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});

test("备用屏恢复主屏的第一下回看留在查看端，不改变输入权代次", async ({ page, browser }) => {
  test.skip(!process.env.SIGO_TEST_HC, "需要真实隔离 PTY 和两个独立查看者。");
  const root = mkdtempSync("/tmp/sigo-history-window-");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let local: LocalEnvironment | undefined;
  let other: Page | undefined;
  try {
    core = await startCore(join(root, "core"), "viewport-probe", undefined, {
      mode: "history-keys",
    });
    const { socketPath, probe } = core;
    await seedSinglePaneSpace(socketPath);
    local = await startLocalEnvironment({ root, coreSocket: socketPath });
    await local.signIn(page);
    const url = new URL(local.href);
    url.searchParams.set("settings", "keyboard");
    await page.goto(url.href);
    const settings = page.getByRole("dialog", { name: "Settings" });
    await settings
      .getByRole("searchbox", { name: "Search shortcuts by name or key" })
      .fill("Page up");
    await settings.getByRole("button", { name: "Change the Page up shortcut" }).click();
    const editor = settings.getByRole("region", { name: "Edit the Page up shortcut" });
    // The key click opens the editor already recording.
    const capture = editor.getByRole("button", { name: "Record combination" });
    await expect(capture).toHaveAttribute("aria-pressed", "true");
    await capture.press("Control+Shift+F8");
    await editor.getByRole("button", { name: "Save binding" }).click();
    await settings.getByRole("button", { name: "Close settings" }).click();
    const viewport = page.getByRole("region", { name: "Terminal screen" });
    const input = page.getByRole("textbox", { name: "Terminal input" });
    await viewport.press("Enter");
    await expect(input).toBeFocused();
    other = await browser.newPage({ viewport: { width: 1480, height: 950 } });
    await local.signIn(other);
    await other.goto(local.href);
    await other.getByRole("region", { name: "Terminal screen" }).press("Enter");
    const historyRange = () =>
      viewport.evaluate((element) => element.scrollHeight - element.clientHeight);
    await expect.poll(historyRange).toBeGreaterThan(1_000);
    const mainRange = await historyRange();
    await other.keyboard.insertText("v");
    // Observer can still pan screens wider than the pane; distinguish history from screen overflow by main-screen scroll range.
    await expect.poll(historyRange).toBeLessThan(mainRange / 2);
    await expect.poll(async () => (await probe()).keys).toBe("76");

    const control = await watchControl(page, "t7");
    const otherPage = other;
    const ownerBefore = control.current();
    const ptyBefore = await probe();
    expect(ownerBefore.owner).toBe("other");
    expect(ownerBefore.holder).toBeDefined();
    const requests = async () =>
      Promise.all([localTakes(page), localTakes(otherPage)]).then(([a, b]) => [a.length, b.length]);
    const requestsBefore = await requests();
    // Pause viewer screen commits first: local VT screen, history range, and shortcut availability sync per frame from the parser worker's SAB.
    // This places the first scrollback check right when the primary screen is restored (bytes arrived) before the viewer UI catches up.
    // The viewer's own parser worker is what the shortcut reads at keydown, so wait on it rather than on the other page's screen (SIGO-364):
    // on a slow machine the two pages' workers receive the same core bytes at different times.
    const viewerOnAlternateScreen = () =>
      viewport
        .locator("canvas")
        .first()
        .evaluate((element) => {
          const hooks: unknown = Reflect.get(window, "sigoTerminalScreen");
          if (!hooks || typeof hooks !== "object" || !("alternateScreen" in hooks))
            throw new Error(
              "Missing window.sigoTerminalScreen.alternateScreen: run `pnpm build:test`.",
            );
          return (hooks.alternateScreen as (element: Element) => boolean | undefined)(element);
        });
    await expect.poll(viewerOnAlternateScreen).toBe(true);
    let reviewRange = 0;
    const resumeFrames = await page.evaluateHandle(() => {
      const request = window.requestAnimationFrame;
      const callbacks: FrameRequestCallback[] = [];
      window.requestAnimationFrame = (callback) => callbacks.push(callback);
      return () => {
        window.requestAnimationFrame = request;
        for (const callback of callbacks) request.call(window, callback);
      };
    });
    try {
      await other.keyboard.insertText("b");
      await expect.poll(async () => (await probe()).keys).toBe("7662");
      // The viewer's parser worker has published the restored primary screen while its UI frames stay paused.
      await expect.poll(viewerOnAlternateScreen).toBe(false);
      await expect(input).toBeFocused();
      await input.evaluate((element) => {
        for (const type of ["keydown", "keyup"]) {
          element.dispatchEvent(
            new KeyboardEvent(type, {
              key: "F8",
              code: "F8",
              ctrlKey: true,
              shiftKey: true,
              bubbles: true,
              cancelable: true,
            }),
          );
        }
      });
      reviewRange = await historyRange();
      await other.keyboard.insertText("n");
      await expect.poll(async () => (await probe()).keys).toBe("76626e");
    } finally {
      await resumeFrames.evaluate((resume) => resume());
      await resumeFrames.dispose();
    }
    // After screen commits resume: output written during scrollback enters history (range grows) while the reading position stays in scrollback.
    await expect.poll(historyRange).toBeGreaterThan(reviewRange);
    await expect
      .poll(async () => ({
        reviewing: await page.getByRole("button", { name: "Jump to latest" }).isVisible(),
        control: control.current(),
        requests: await requests(),
        pty: await probe(),
      }))
      .toMatchObject({
        reviewing: true,
        control: ownerBefore,
        requests: requestsBefore,
        pty: { ...ptyBefore, keys: "76626e" },
      });
    console.log("普通屏恢复时输入权与代次", ownerBefore, control.current());
    control.close();
  } finally {
    await cleanUp(
      () => other?.close(),
      () => local?.dispose(),
      () => core?.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});
