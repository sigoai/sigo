import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { z } from "zod";

import { requireScreenText } from "./canvas-probes.ts";
import { captureScreen, cleanUp, layoutRpc, startCore, type ProbeReading } from "./core-fixture.ts";
import { launchDesktop } from "./desktop-fixture.ts";
import { startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";
import { seedTerminalSplit } from "./terminal-split-fixture.ts";

// Size requests are sent from the main thread to the parser worker (ADR-0028): `take` on control acquisition or `resize` when held, keyed by mountId.
// Record these messages to distinguish duplicate page requests from core deduplication.
async function recordSizes(page: Page) {
  return page.evaluateHandle(() => {
    const sizes: { id: string; cols: number; rows: number }[] = [];
    for (const proto of [Worker.prototype, MessagePort.prototype]) {
      proto.postMessage = new Proxy(proto.postMessage, {
        apply(target, self, args) {
          const [message] = args;
          if (
            (message?.t === "resize" || message?.t === "take") &&
            typeof message.mountId === "number"
          ) {
            sizes.push({ id: String(message.mountId), cols: message.cols, rows: message.rows });
          }
          return Reflect.apply(target, self, args);
        },
      });
    }
    return sizes;
  });
}

async function dragWriter(
  page: Page,
  socket: string,
  probe: () => Promise<ProbeReading>,
  vertical: boolean,
  sizes: Awaited<ReturnType<typeof recordSizes>>,
) {
  const sample = page.locator('[data-layout-pane="sample"]');
  const canvas = sample.locator("canvas").first();
  const readScreen = await captureScreen(page);
  const screen = () => readScreen(canvas);
  const version = async () =>
    z.object({ version: z.number() }).parse((await layoutRpc(socket, "doc.get")).result).version;
  const initialVersion = await version();
  const divider = page.locator(
    `[role="separator"][data-layout-split="${vertical ? "columns" : "rows"}"]`,
  );
  await expect(divider).not.toHaveAttribute("aria-disabled", "true");
  const line = await divider.boundingBox();
  if (!line) throw new Error("分隔线不可见");
  const x = line.x + line.width / 2,
    y = line.y + line.height / 2;
  const move = (delta: number, steps: number) =>
    page.mouse.move(x + (vertical ? 0 : delta), y + (vertical ? delta : 0), { steps });
  const axis = vertical ? 1 : 0;
  const initial = await probe();
  await expect.poll(screen).toContain(`GRID[${initial.grid.join("x")}]`);
  // The shared renderer canvas can span both panes. Measure the grid inside the writer pane.
  const bounds = await sample.locator("[data-terminal-view] > div:first-child").boundingBox();
  if (!bounds) throw new Error("The writer terminal surface is not visible.");
  const cell = (vertical ? bounds.height : bounds.width) / initial.grid[axis];
  await move(0, 1);
  await page.mouse.down();
  let finalId = "";
  let count = 0;
  try {
    // Move continuously and read program grid right after the final step without waiting for the trailing settle timer.
    for (let delta = 4; delta <= 96; delta += 4) {
      await move(delta, 1);
      await page.evaluate(
        () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())),
      );
    }
    console.log("连续拖动", {
      vertical,
      initial: initial.grid,
      current: (await probe()).grid,
      line,
      end: await divider.boundingBox(),
    });
    expect((await probe()).grid[axis]).toBeGreaterThan(initial.grid[axis]);
    // Drag back six whole cells and verify program reading and redraw marker on screen while still holding.
    await move(-Math.round(6 * cell), 5);
    await expect.poll(async () => (await probe()).grid[axis]).toBe(initial.grid[axis] - 6);
    const held = await probe();
    await expect.poll(screen).toContain(`GRID[${held.grid.join("x")}]`);
    // Probe draws X on the last row and last column of the real PTY; read back character position from the renderer.
    await expect
      .poll(async () => {
        const rows = (await screen()).split("\n");
        return [rows.length, rows.at(-1)?.indexOf("X")];
      })
      .toEqual([held.grid[1], held.grid[0] - 1]);
    const sent = await sizes.jsonValue();
    const latest = sent.findLast(
      ({ cols, rows }) => cols === held.grid[0] && rows === held.grid[1],
    );
    if (!latest) throw new Error("没有记录到当前窗格的尺寸请求");
    finalId = latest.id;
    count = sent.filter(({ id }) => id === finalId).length;
    const extent = await sample
      .getByRole("region", { name: "Terminal screen" })
      .evaluate((el, vertical) => (vertical ? el.clientHeight : el.clientWidth), vertical);
    const base = -Math.round(6 * cell);
    const nudge = (extent - 16) % cell < cell / 2 ? 1 : -1;
    for (const offset of [nudge, 0, nudge, 0]) {
      await move(base + offset, 1);
      await page.evaluate(
        () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())),
      );
    }
    expect(await version()).toBe(initialVersion);
  } finally {
    await page.mouse.up();
  }
  await expect.poll(version).toBe(initialVersion + 1);
  expect((await probe()).grid[axis]).toBe(initial.grid[axis] - 6);
  expect((await sizes.jsonValue()).filter(({ id }) => id === finalId)).toHaveLength(count);
}

for (const desktop of [false, true]) {
  test(`持有端连续横竖拖动真实 PTY，松手保存一次 ${desktop ? "@desktop" : "Web"}`, async ({
    page,
  }) => {
    test.skip(
      !process.env.SIGO_TEST_HC || (desktop && process.env.SIGO_TEST_DESKTOP !== "1"),
      "需要隔离 core 和对应平台",
    );
    test.setTimeout(90_000);
    const root = mkdtempSync("/tmp/sigo-writer-split-");
    mkdirSync(join(root, "herdr-core"));
    const socket = join(root, "herdr-core", "default.sock");
    let core: Awaited<ReturnType<typeof startCore>> | undefined;
    let local: LocalEnvironment | undefined;
    let app: ElectronApplication | undefined;
    try {
      core = await startCore(join(root, "core"), "grid-probe", socket, {
        mode: "grid",
        extraTerminals: ["right", "bottom"],
      });
      const [right, bottom] = core.extraAddresses;
      if (!right || !bottom) throw new Error("缺少相邻终端");
      await seedTerminalSplit(socket, right, bottom);
      if (desktop) {
        app = await launchDesktop(root, undefined, { env: { HC_SOCKET: socket } });
        page = await app.firstWindow();
      } else {
        local = await startLocalEnvironment({ root, coreSocket: socket });
        await local.signIn(page);
        await page.goto(local.href);
      }
      await requireScreenText(page);
      await page
        .locator('[data-layout-pane="sample"]')
        .getByRole("textbox", { name: "Terminal input" })
        .fill("a");
      await expect.poll(async () => (await core!.probe()).keys).toBe("61");
      const sizes = await recordSizes(page);
      for (const vertical of [false, true])
        await dragWriter(page, socket, core.probe, vertical, sizes);
    } finally {
      await cleanUp(
        () => app?.close(),
        () => local?.dispose(),
        () => core?.stop(),
        () => rmSync(root, { recursive: true, force: true }),
      );
    }
  });
}
