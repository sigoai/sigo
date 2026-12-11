import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import { captureScreen, readProbe, seedSinglePaneSpace, startCore } from "./core-fixture.ts";
import { localTakes, startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";

// PTY sizing follows user attention like herdr-app (GLOSSARY "Take control", ADR-0016): opening a terminal focuses its pane and takes
// control at its own dimensions without typing; after an external client (Herdr app, `hc attach`) or another device changes the size,
// refocusing the window is passive and does not steal it back, while a click on the terminal screen reclaims it.
// External resizing comes from real `hc attach` (a separate PTY); expected values read the actual PTY grid reported by the probe and
// compare against take-control requests sent by the page over the data channel.

const hc = process.env.SIGO_TEST_HC;

/** Columns and rows from the page's most recent take-control request over the data channel (test-build hook `sigoLocalTakes`). */
async function lastRequestedGrid(page: Page) {
  const last = (await localTakes(page)).at(-1);
  return last && ([last.cols, last.rows] as [number, number]);
}

/** Simulates the user switching back to this window: window regains focus. */
function refocus(page: Page) {
  return page.evaluate(() => window.dispatchEvent(new Event("focus")));
}

/** The user presses on the terminal screen (herdr-app: mouse down requests the pane's fit). */
function pressScreen(page: Page) {
  return page
    .locator(".terminal-viewport")
    .first()
    .click({ position: { x: 40, y: 40 } });
}

/** Verifies the PTY size stays unchanged over a period (no tug-of-war). */
async function expectSteady(monitor: string, grid: [number, number]) {
  for (let index = 0; index < 6; index++) {
    expect((await readProbe(monitor)).grid).toEqual(grid);
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

test("opening takes control at this pane's size; refocusing does not steal back; clicking the screen reclaims", async ({
  page,
  browser,
}) => {
  test.skip(!hc, "需要隔离的真实 hc");
  test.setTimeout(120_000);
  const root = mkdtempSync("/tmp/hb-er-");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let local: LocalEnvironment | undefined;
  const other = await browser.newPage({ viewport: { width: 420, height: 700 } });
  try {
    core = await startCore(join(root, "core"), "external-resize");
    await seedSinglePaneSpace(core.socketPath);
    const monitor = core.monitor;
    if (!monitor || !core.direct) throw new Error("需要真实 core 的探针与直连客户端。");
    local = await startLocalEnvironment({ root, coreSocket: core.socketPath });
    const screen = await captureScreen(page);
    const original = (await readProbe(monitor)).grid;
    await local.signIn(page);
    await page.goto(local.href);
    await page.getByRole("link", { name: "external-resize" }).click();
    await expect.poll(screen).toContain("KEYS[]");

    // 1. Open without typing: PTY already took control at this Pane's size, and no keys were sent.
    await expect.poll(() => lastRequestedGrid(page)).toBeDefined();
    const sigo = (await lastRequestedGrid(page)) as [number, number];
    expect(sigo).not.toEqual(original);
    await expect.poll(async () => (await readProbe(monitor)).grid).toEqual(sigo);
    expect((await readProbe(monitor)).keys).toBe("");

    // 2. External client attaches at 57x19 and stays connected (like Herdr app staying open): it owns the size and Sigo does not steal it back.
    const cli = core.direct(57, 19);
    const closed = once(cli, "exit");
    try {
      const [message] = await once(cli.stdout, "data");
      expect(String(message).trim()).toBe("ready");
      await expect.poll(async () => (await readProbe(monitor)).grid).toEqual([57, 19]);
      await expectSteady(monitor, [57, 19]);

      // 3. Switch back to the Sigo window: passive, the external client keeps the size.
      await refocus(page);
      await expectSteady(monitor, [57, 19]);

      // 4. Click the terminal screen: PTY returns to this Pane's dimensions without typing.
      await pressScreen(page);
      await expect.poll(async () => (await readProbe(monitor)).grid).toEqual(sigo);
    } finally {
      cli.stdin.end();
      await closed;
    }

    // 5. Another device opens the same terminal: it is being watched so it owns the size; after receiving "Controlled elsewhere", this page does not steal it back.
    await local.signIn(other);
    await other.goto(local.href);
    await other.getByRole("link", { name: "external-resize" }).click();
    await expect.poll(() => lastRequestedGrid(other)).toBeDefined();
    const second = (await lastRequestedGrid(other)) as [number, number];
    expect(second).not.toEqual(sigo);
    await expect.poll(async () => (await readProbe(monitor)).grid).toEqual(second);
    await expectSteady(monitor, second);

    // 6. This page regains focus: passive, the other device keeps the size.
    const requested = (await localTakes(page)).length;
    await refocus(page);
    await expectSteady(monitor, second);
    expect((await localTakes(page)).length).toBe(requested);

    // 7. Click the terminal screen: reclaims size (with the takeover banner below the title bar, row count may be smaller than step 1; use this request's dimensions).
    await pressScreen(page);
    await expect.poll(async () => (await localTakes(page)).length).toBeGreaterThan(requested);
    const reclaimed = (await lastRequestedGrid(page)) as [number, number];
    expect(reclaimed).not.toEqual(second);
    await expect.poll(async () => (await readProbe(monitor)).grid).toEqual(reclaimed);
    expect((await readProbe(monitor)).keys).toBe("43");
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
