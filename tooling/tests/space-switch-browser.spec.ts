import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { cleanUp, evidenceDir, startCore } from "./core-fixture.ts";
import { startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";
import { writeProbeSpaces } from "./space-switch-probe-layout.ts";
import { watchSwitch, type Stamp } from "./space-switch-timing.ts";

test("浏览器实验切换后，侧栏、历史、焦点与真实 PTY 指向同一 Space", async ({ page }) => {
  test.skip(!process.env.SIGO_TEST_HC, "需要真实隔离 core");
  test.setTimeout(75_000);
  const root = mkdtempSync("/tmp/sigo-switch-web-");
  const socket = join(root, "core.sock");
  const out = mkdtempSync(join(evidenceDir("SIGO-215"), "web-"));
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let local: LocalEnvironment | undefined;
  try {
    core = await startCore(join(root, "core"), "alpha", socket, {
      extraTerminals: ["bravo"],
      sceneMarkers: true,
    });
    await writeProbeSpaces(socket, ["AAAA", "BBBB"], ["t7", ...core.extraAddresses]);
    local = await startLocalEnvironment({ root, coreSocket: socket });
    await local.signIn(page);
    await page.addInitScript(watchSwitch);
    await page.goto(local.href);
    const input = (id: string) =>
      page.locator(`.workbench-tree[data-scene-space="${id}"]:not([inert]):not([hidden]) textarea`);
    const row = (id: string) => page.locator(`[data-slot=space-row][data-space-id="${id}"]`);
    const bravoLink = await row("BBBB").getAttribute("href");
    if (!bravoLink) throw new Error("Space BBBB is missing its history destination");
    const bravoHref = new URL(bravoLink, local.href).href;
    const probes = () => Promise.all([core!.probe(), core!.probeExtra!(0)]);
    const snapshots = [];
    for (const [i, id] of ["AAAA", "BBBB", "AAAA", "BBBB"].entries()) {
      await page.evaluate(() => {
        (Reflect.get(window, "switchStamps") as Stamp[]).length = 0;
      });
      if (i === 0)
        await page
          .locator('.workbench-tree[data-scene-space="AAAA"]:not([hidden]) .terminal-viewport')
          .click();
      if (i === 1) await row(id).press("Enter");
      if (i === 2) await page.goBack();
      if (i === 3) await page.goForward();
      await expect(row(id)).toHaveAttribute("aria-pressed", "true");
      await expect(input(id)).toBeFocused({ timeout: 15000 });
      const before = await probes();
      await page.keyboard.type("s");
      await expect
        .poll(async () => (await probes()).map((p) => p.keys))
        .toEqual(
          before.map((p, index) => p.keys + (index === (id === "AAAA" ? 0 : 1) ? "73" : "")),
        );
      const stages = await page.evaluate(() => Reflect.get(window, "switchStamps") as Stamp[]);
      if (i > 0)
        expect(stages.filter((s) => s.phase === "published").map((s) => s.target)).toEqual([id]);
      // The scene can receive input before its URL is committed. Wait for the history entry before traversing it.
      await expect(page).toHaveURL(id === "AAAA" ? local.href : bravoHref);
      snapshots.push({ id, url: page.url(), probes: await probes(), stages });
    }
    await page.screenshot({ path: join(out, "工作台.png") });
    writeFileSync(join(out, "输入.json"), JSON.stringify(snapshots, null, 2));
  } finally {
    await cleanUp(
      () => local?.dispose(),
      () => core?.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});
