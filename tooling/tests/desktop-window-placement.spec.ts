import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type ElectronApplication } from "@playwright/test";

import { startCore } from "./core-fixture.ts";
import { launchDesktop } from "./desktop-fixture.ts";

async function expectCenteredWindow(app: ElectronApplication, phase: string) {
  const page = await app.firstWindow();
  const { bounds, cursor, workArea } = await app.evaluate(({ BrowserWindow, screen }) => {
    const window = BrowserWindow.getAllWindows()[0];
    if (!window) throw new Error("Workbench window is missing.");
    const cursor = screen.getCursorScreenPoint();
    return {
      bounds: window.getBounds(),
      cursor,
      workArea: screen.getDisplayNearestPoint(cursor).workArea,
    };
  });
  await test.info().attach(phase, {
    body: JSON.stringify({ bounds, cursor, workArea }, null, 2),
    contentType: "application/json",
  });

  expect(bounds.x).toBeGreaterThanOrEqual(workArea.x);
  expect(bounds.y).toBeGreaterThanOrEqual(workArea.y);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(workArea.x + workArea.width);
  expect(bounds.y + bounds.height).toBeLessThanOrEqual(workArea.y + workArea.height);
  expect(bounds.width).toBe(Math.min(1280, workArea.width));
  expect(bounds.height).toBe(Math.min(900, workArea.height));
  const leftMargin = bounds.x - workArea.x;
  const rightMargin = workArea.x + workArea.width - (bounds.x + bounds.width);
  const topMargin = bounds.y - workArea.y;
  const bottomMargin = workArea.y + workArea.height - (bounds.y + bounds.height);
  expect(Math.abs(leftMargin - rightMargin)).toBeLessThanOrEqual(1);
  expect(Math.abs(topMargin - bottomMargin)).toBeLessThanOrEqual(1);
  return page;
}

test("desktop centers the workbench on the cursor display at launch and Dock activation @desktop", async () => {
  test.skip(
    process.platform !== "darwin" ||
      process.env.SIGO_TEST_DESKTOP !== "1" ||
      !process.env.SIGO_TEST_HC,
    "Requires a macOS graphical session, SIGO_TEST_DESKTOP=1, and an isolated hc core.",
  );

  const root = mkdtempSync("/tmp/sigo-placement-");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let app: ElectronApplication | undefined;
  try {
    mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
    const socket = join(root, "herdr-core", "default.sock");
    core = await startCore(join(root, "core"), "placement-probe", socket);
    app = await launchDesktop(root, undefined, { env: { HC_SOCKET: socket } });

    const page = await expectCenteredWindow(app, "launch-bounds");
    const window = await app.browserWindow(page);
    await window.evaluate((view) => view.close());
    await expect.poll(() => app?.windows().length).toBe(0);

    await app.evaluate(({ app }) => {
      app.emit("activate", {}, false);
    });
    await expectCenteredWindow(app, "reopen-bounds");
  } finally {
    try {
      await app?.close();
    } finally {
      await core?.stop();
      rmSync(root, { recursive: true, force: true });
    }
  }
});
