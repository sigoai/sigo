import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import { evidenceDir, layoutRpc, startCore } from "./core-fixture.ts";
import { localTakes, startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";

// SIGO-291 (ADR-0016 revision, ADR-0028): Take control rides the data channel without blocking switches.
// Two BrowserContexts each redeem a Local owner session, acting as two devices (two control scopes). Real isolated core:
// trust only the probe (probe.py) for PTY dimensions and delivered bytes. Take control goes over the data channel
// worker's WebSocket, invisible to page probes: read the test-build instrumentation `sigoLocalTakes` for takes sent by
// this page; no terminal HTTP requests outside the data channel may appear on click paths.

test.setTimeout(240_000);

const hc = process.env.SIGO_TEST_HC;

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

const pane = (id: string, terminal: string) => ({ id, type: "block", content: { terminal } });

type Grid = [number, number];

/** Default PTY size assigned by core when no active client is attached (briefly during handoff when the old stream disconnects). */
const CORE_DETACHED_GRID = "200x120";

/** Core columns and rows displayed in the visible pane's title bar. */
async function paneGrid(page: Page): Promise<Grid | undefined> {
  const label = await page
    .locator('[data-slot="pane-card"]:visible [data-slot="pane-grid"]')
    .first()
    .getAttribute("aria-label");
  const [, cols, rows] = /^(\d+) columns, (\d+) rows$/.exec(label ?? "") ?? [];
  return cols && rows ? [Number(cols), Number(rows)] : undefined;
}

/** Number of take-control requests sent by this page for a given terminal. */
async function takesOf(page: Page, address: string) {
  return (await localTakes(page)).filter((take) => take.address === address).length;
}

/** Window returns to foreground (gains attention): page receives focus event. Both context pages are under focus emulation where hasFocus is true. */
function attend(page: Page) {
  return page.evaluate(() => window.dispatchEvent(new Event("focus")));
}

async function openSpace(local: LocalEnvironment, page: Page) {
  await local.signIn(page);
  await page.goto(local.href);
  // Only this single Space exists: opening the computer selects it immediately (narrow-window sticky sidebar header would cover clicks, so skip clicking).
  await expect(
    page
      .locator('[data-slot="sidebar-spaces"] [data-slot="space-row"]')
      .filter({ hasText: "接管" }),
  ).toHaveAttribute("data-selected", "true");
  await expect(page.locator(".workbench-stage")).toBeVisible();
}

async function selectTab(page: Page, name: string) {
  const tabs = page.getByRole("region", { name: "Tab bar" });
  await tabs.getByRole("tab", { name }).click();
  await expect(tabs.getByRole("tab", { name })).toHaveAttribute("aria-selected", "true");
}

/** Poll the probe over a period: PTY dimensions remain steady at `grid` without ping-ponging. */
async function holdsSteady(read: () => Promise<Grid>, grid: Grid, ms = 1500) {
  const seen = new Set<string>();
  const end = Date.now() + ms;
  while (Date.now() < end) {
    seen.add((await read()).join("x"));
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return [...seen].join(",") === grid.join("x") ? true : [...seen];
}

/** Wait for ownership to reach the pane's post-handoff grid and for layout to settle. */
async function settledPaneGrid(page: Page, read: () => Promise<Grid>, previous: Grid) {
  let settled: Grid | undefined;
  await expect
    .poll(
      async () => {
        const current = await read();
        const matches =
          current.join() !== previous.join() && current.join() === (await paneGrid(page))?.join();
        const stable = matches && current.join() === settled?.join();
        settled = matches ? current : undefined;
        return stable;
      },
      { intervals: [500] },
    )
    .toBe(true);
  return await read();
}

test("terminal clicks hand off control over the data channel and background tabs stay passive", async ({
  page,
  browser,
}) => {
  test.skip(!hc, "需要 SIGO_TEST_HC：PTY 行列与按键字节要真实 core");
  const root = mkdtempSync("/tmp/hb-take-");
  const evidence = evidenceDir("SIGO-291");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let local: LocalEnvironment | undefined;
  const other = await browser.newPage({ viewport: { width: 640, height: 480 } });
  try {
    core = await startCore(join(root, "core"), "tk-a", undefined, { extraTerminals: ["tk-b"] });
    const { probeExtra } = core;
    if (!probeExtra) throw new Error("隔离 core 没起额外终端");
    const probeB = () => probeExtra(0);
    const ptyB = async (): Promise<Grid> => (await probeB()).grid;
    const reply = await layoutRpc(core.socketPath, "doc.set", {
      version: 0,
      value: {
        spaces: [
          {
            id: "sp",
            name: "接管",
            folder: "",
            tabs: [
              { id: "tab-a", name: "甲", root: pane("pa", "t7") },
              { id: "tab-b", name: "乙", root: pane("pb", "t8") },
            ],
          },
        ],
      },
    });
    expect(reply.result).toEqual({ version: 1 });
    local = await startLocalEnvironment({ root, coreSocket: core.socketPath });
    await page.setViewportSize({ width: 1200, height: 800 });

    const controlRequests: string[] = [];
    for (const device of [page, other])
      device.on("request", (request) => {
        const { pathname } = new URL(request.url());
        if (pathname.startsWith("/api/terminal/") && pathname !== "/api/terminal/records")
          controlRequests.push(request.url());
      });

    // The first claim may relayout by one column after the initial size.
    const initial = await ptyB();
    await openSpace(local, other);
    await selectTab(other, "乙");
    const initialOtherGrid = await settledPaneGrid(other, ptyB, initial);

    // This device peeks at the second tab, then leaves it in the background.
    await openSpace(local, page);
    await selectTab(page, "乙");
    await expect.poll(async () => (await ptyB()).join() !== initialOtherGrid.join()).toBe(true);
    const foregroundGrid = await ptyB();
    await selectTab(page, "甲");
    await other.getByRole("region", { name: "Terminal screen" }).click();
    const otherGrid = await settledPaneGrid(other, ptyB, foregroundGrid);

    // AC3: Background-mounted t8 does not resize PTY or steal input control: resizing this window or refocusing it does not count as attention on t8.
    const backgroundTakes = await takesOf(page, "t8");
    await page.setViewportSize({ width: 1100, height: 760 });
    await attend(page);
    expect(await holdsSteady(ptyB, otherGrid)).toBe(true);
    expect(await takesOf(page, "t8")).toBe(backgroundTakes);
    expect((await probeB()).keys).toBe("");

    // AC1 + AC2: Switching to t8 held by another viewer paints immediately; type right away without waiting for PTY.
    const tabs = page.getByRole("region", { name: "Tab bar" });
    const timing = await page.evaluate(async () => {
      const host = Reflect.get(window, "sigoTerminalScreen") as {
        screenText(element: Element): Promise<string | undefined>;
      };
      const tab = [...document.querySelectorAll<HTMLElement>('[role="tab"]')].find(
        (element) => element.textContent?.trim() === "乙",
      );
      if (!tab) throw new Error("没有 乙 标签");
      const begin = performance.now();
      tab.click();
      for (;;) {
        await new Promise((resolve) => requestAnimationFrame(resolve));
        const viewport = [...document.querySelectorAll<HTMLElement>(".terminal-viewport")].find(
          (element) => element.dataset.sceneAddress === "t8" && element.offsetWidth > 0,
        );
        const marker = viewport?.querySelector("canvas");
        const text = marker && (await host.screenText(marker));
        if (text?.includes("KEYS[")) return { frame: performance.now() - begin };
        if (performance.now() - begin > 5000) throw new Error("切过去 5 秒没画出画面");
      }
    });
    await expect(tabs.getByRole("tab", { name: "乙" })).toHaveAttribute("aria-selected", "true");
    const typedAt = Date.now();
    await page.getByRole("region", { name: "Terminal screen" }).click();
    await page.keyboard.type("xyz");
    await page.keyboard.press("Enter");
    await expect.poll(async () => (await probeB()).keys).toBe("78797a0d");
    // PTY dimensions update to this pane's size (after window resize): matches the title bar and differs from the other device's size.
    await expect
      .poll(async () => {
        const pty = await ptyB();
        return pty.join() !== otherGrid.join() && pty.join() === (await paneGrid(page))?.join();
      })
      .toBe(true);
    const ptyAfter = Date.now() - typedAt;
    const pageGrid = await ptyB();

    // AC4: Foregrounding a window is passive. Each deliberate screen click takes control once,
    // and the displaced side shows a banner without stealing control back.
    // Pane height may change with banners like "Observing": compare against the title bar dimensions of whichever side gained attention.
    const rounds: { who: string; grid: Grid; takes: [number, number]; winches: string[] }[] = [];
    let previous = pageGrid;
    for (let round = 0; round < 2; round += 1) {
      for (const [who, device] of [
        ["other", other],
        ["page", page],
      ] as const) {
        const before: [number, number] = [await takesOf(page, "t8"), await takesOf(other, "t8")];
        const winchesBefore = (await probeB()).winches ?? 0;
        await attend(device);
        expect(await holdsSteady(ptyB, previous, 500)).toBe(true);
        expect([await takesOf(page, "t8"), await takesOf(other, "t8")]).toEqual(before);
        await device.getByRole("region", { name: "Terminal screen" }).click();
        await expect
          .poll(async () => {
            const pty = await ptyB();
            return (
              pty.join() !== previous.join() && pty.join() === (await paneGrid(device))?.join()
            );
          })
          .toBe(true);
        // The side gaining attention dismisses its own banner (shown when displaced) first and takes control at the post-dismissal pane height: program receives only one SIGWINCH
        // (SIGO-290 fix; previously took control at banner height and resized again after dismissal, causing two).
        await new Promise((resolve) => setTimeout(resolve, 500));
        await expect
          .poll(async () => (await ptyB()).join() === (await paneGrid(device))?.join())
          .toBe(true);
        const grid = await ptyB();
        const watcher = device === page ? other : page;
        await expect(watcher.locator('[data-slot="pane-other-input"]:visible')).toBeVisible();
        expect(await holdsSteady(ptyB, grid)).toBe(true);
        const after: [number, number] = [await takesOf(page, "t8"), await takesOf(other, "t8")];
        expect(after).toEqual(
          device === page ? [before[0] + 1, before[1]] : [before[0], before[1] + 1],
        );
        const probed = await probeB();
        const count = (probed.winches ?? 0) - winchesBefore;
        const resized = count > 0 ? (probed.winchGrids ?? []).slice(-count) : [];
        // When the old active stream disconnects, core resets PTY to its default size (core behavior, not client-side); this client only requests one resize,
        // directly to the post-dismissal pane dimensions.
        const requested = resized.filter((size) => size !== CORE_DETACHED_GRID);
        expect(requested, `${who} 获得注意后 PTY 尺寸只改一次`).toEqual([grid.join("x")]);
        rounds.push({ who, grid, takes: after, winches: resized });
        previous = grid;
      }
    }

    // After the other side takes control and moves t8 to the background (its lease suspends, so this side sees no holder): resizing this window only changes pane size,
    // which is not attention and must not resize the terminal held in the other side's background.
    await other.getByRole("region", { name: "Terminal screen" }).click();
    // Take control waits for the frame after banner dismissal: first wait for PTY to leave this side's dimensions, then verify it matches the other side's title bar.
    await expect
      .poll(async () => {
        const pty = await ptyB();
        return pty.join() !== previous.join() && pty.join() === (await paneGrid(other))?.join();
      })
      .toBe(true);
    const suspendedGrid = await ptyB();
    await selectTab(other, "甲");
    const idleTakes = await takesOf(page, "t8");
    await page.setViewportSize({ width: 1000, height: 700 });
    expect(await holdsSteady(ptyB, suspendedGrid)).toBe(true);
    expect(await takesOf(page, "t8")).toBe(idleTakes);

    // After alternating attention, typing stays in order (typing on this device takes control).
    await page.getByRole("region", { name: "Terminal screen" }).click();
    await page.keyboard.type("q");
    await expect.poll(async () => (await probeB()).keys).toBe("78797a0d71");

    // AC5: Zero take-control HTTP requests across the whole round of clicks and switches.
    expect(controlRequests).toEqual([]);

    writeFileSync(
      join(evidence, "take-in-channel.json"),
      JSON.stringify(
        {
          otherGrid,
          pageGrid,
          switchToFrameMs: Math.round(timing.frame),
          typeToPtyGridMs: ptyAfter,
          rounds,
          takes: { page: await localTakes(page), other: await localTakes(other) },
        },
        null,
        2,
      ),
    );
    console.log("SIGO-291 切到别人持有的终端：点击到画面", Math.round(timing.frame), "ms");
  } finally {
    await other.close();
    await local?.dispose();
    try {
      await core?.stop();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});
