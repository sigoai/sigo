import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { z } from "zod";

import { cleanUp, layoutRpc, startCore } from "./core-fixture.ts";
import { launchDesktop } from "./desktop-fixture.ts";
import { startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";
import { decodePng } from "./png-pixels.ts";
import { captureWorkbench } from "./space-switch-frames.ts";
import { referenceFrame } from "./space-switch-timing.ts";

function markClick() {
  document.addEventListener(
    "click",
    (event) => {
      if (
        event.isTrusted &&
        event.target instanceof Element &&
        event.target.closest('[role="tab"]')
      ) {
        document.documentElement.dataset.tabClick = String(
          performance.timeOrigin + performance.now(),
        );
      }
    },
    true,
  );
}

async function measureTarget(page: Page, afterClick?: () => Promise<void>) {
  const button = page.getByRole("tab", { name: "目标" });
  const viewport = page.locator(".workbench-tree:not([hidden]) .terminal-viewport").first();
  const box = await viewport.boundingBox();
  if (!box) throw new Error("缺少源终端视口");
  // Sample the left side of the color marker to avoid the trailing cursor; both tabs have one pane sharing the same viewport rect.
  const marker = (png: Buffer, color: readonly number[]) => {
    const frame = decodePng(png);
    const rows: number[] = [];
    for (let y = Math.ceil(box.y); y < box.y + 60; y++) {
      let count = 0;
      for (let x = Math.ceil(box.x); x < box.x + 64; x++) {
        const pixel = frame.at(x, y);
        if (pixel.every((channel, index) => Math.abs(channel - color[index]!) <= 8)) count++;
      }
      if (count >= 8) rows.push(y);
    }
    return rows;
  };
  const stop = await captureWorkbench(page);
  await button.click();
  await afterClick?.();
  await expect(button).toHaveAttribute("aria-selected", "true");
  await expect(page.locator("[data-scene-handoff], [data-scene-sizing]")).toHaveCount(0);
  // CDP may deliver the actual composited frame slightly after DOM commit and input handoff.
  await page.waitForTimeout(180);
  const frames = await stop();
  const clickAt = Number(await page.locator("html").getAttribute("data-tab-click"));
  expect(clickAt).toBeGreaterThan(0);
  const settled = await referenceFrame(page);
  const reference = decodePng(settled);
  const colors = new Map<string, { color: readonly number[]; count: number }>();
  for (let y = Math.ceil(box.y); y < box.y + 60; y++) {
    for (let x = Math.ceil(box.x); x < box.x + 64; x++) {
      const color = reference.at(x, y);
      const [r, g, b] = color;
      if (b <= r + 100 || b <= g + 100) continue;
      const key = color.join();
      colors.set(key, { color, count: (colors.get(key)?.count ?? 0) + 1 });
    }
  }
  const strongest = [...colors.values()].sort((a, b) => b.count - a.count)[0];
  if (!strongest) throw new Error("稳定帧缺少目标色标");
  const stable = marker(settled, strongest.color);
  expect(stable.length).toBeGreaterThan(8);
  const targetFrames = frames
    .filter(({ time }) => time * 1_000 >= clickAt)
    .map(({ png, time }) => ({
      rows: marker(png, strongest.color),
      at: Math.round(time * 1_000 - clickAt),
    }))
    .filter(({ rows }) => rows.length);
  expect(targetFrames.length).toBeGreaterThan(0);
  return { stable, targetFrames, settled };
}

for (const [platform, deviceScaleFactor] of [
  ["Chromium", 1],
  ["Chromium 非整数像素比", 1.25],
  ["Electron", 1],
] as const) {
  const desktop = platform === "Electron";
  test.describe(platform, () => {
    test.use({ deviceScaleFactor });
    test(`目标终端从首帧到实时画面保持相同的行高和位置${desktop ? " @desktop" : ""}`, async ({
      page: webPage,
      browserName,
    }, info) => {
      test.skip(!process.env.SIGO_TEST_HC, "需要隔离 core 和真实 PTY");
      test.skip(
        desktop ? process.env.SIGO_TEST_DESKTOP !== "1" : browserName !== "chromium",
        "需要 Electron 或 Chromium 采集合成帧",
      );
      test.setTimeout(60_000);
      const root = mkdtempSync("/tmp/sigo-scene-pixels-");
      const socket = join(root, "herdr-core", "default.sock");
      mkdirSync(join(root, "herdr-core"));
      let core: Awaited<ReturnType<typeof startCore>> | undefined;
      let app: ElectronApplication | undefined;
      let local: LocalEnvironment | undefined;
      try {
        const isolated = await startCore(join(root, "core"), "source", socket, {
          extraTerminals: ["spare-a", "spare-b", "spare-c", "target"],
          sceneMarkers: true,
        });
        core = isolated;
        const address = isolated.extraAddresses[3]!;
        const { result } = z
          .object({ result: z.object({ version: z.number() }) })
          .parse(await layoutRpc(socket, "doc.get"));
        await layoutRpc(socket, "doc.set", {
          version: result.version,
          value: {
            spaces: [
              {
                id: "space",
                name: "切换",
                folder: "",
                tabs: [
                  ["源", "t7"],
                  ["目标", address],
                ].map(([name, terminal], index) => ({
                  id: `tab-${index}`,
                  name,
                  root: { type: "block", id: `pane-${index}`, content: { terminal } },
                })),
              },
            ],
          },
        });
        const probe = () => isolated.probeExtra!(3);
        await expect(async () => expect((await probe()).grid).toEqual([200, 120])).toPass();
        let page = webPage;
        if (desktop) {
          app = await launchDesktop(root, undefined, { env: { HC_SOCKET: socket } });
          page = await app.firstWindow();
        } else {
          local = await startLocalEnvironment({ root, coreSocket: socket });
          await local.signIn(page);
        }
        await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
        await page.addInitScript(markClick);
        if (local) await page.goto(local.href);
        else await page.reload();
        await expect(
          page.locator(".workbench-tree:not([hidden]) .terminal-viewport canvas"),
        ).toHaveCount(1);
        expect((await probe()).grid).toEqual([200, 120]);
        const historyBefore = await page.evaluate(() => history.length);
        const first = await measureTarget(page);
        expect(await page.evaluate(() => [history.length, history.state.tabId])).toEqual([
          historyBefore + 1,
          "tab-1",
        ]);
        const settledGrid = (await probe()).grid;
        expect(settledGrid).not.toEqual([200, 120]);
        await page.getByRole("tab", { name: "源" }).click();
        await expect(page.getByRole("tab", { name: "源" })).toHaveAttribute(
          "aria-selected",
          "true",
        );
        await expect(page.locator("[data-scene-handoff], [data-scene-sizing]")).toHaveCount(0);
        // ADR-0028: URL update runs after the new screen paints, not on the same frame as selection state.
        await expect
          .poll(() => page.evaluate(() => [history.length, history.state.tabId]))
          .toEqual([historyBefore + 2, "tab-0"]);
        const returned = await measureTarget(page);
        expect((await probe()).grid).toEqual(settledGrid);
        await page.keyboard.type("z");
        await expect.poll(async () => (await probe()).keys).toBe("7a");
        await page.getByRole("tab", { name: "目标" }).click();
        await expect
          .poll(() => page.evaluate(() => [history.length, history.state.tabId]))
          .toEqual([historyBefore + 3, "tab-1"]);
        await page.goBack();
        await expect(page.getByRole("tab", { name: "源" })).toHaveAttribute(
          "aria-selected",
          "true",
        );
        await page.goForward();
        await expect(page.getByRole("tab", { name: "目标" })).toHaveAttribute(
          "aria-selected",
          "true",
        );
        expect(await page.evaluate(() => history.length)).toBe(historyBefore + 3);
        for (const [name, sample] of [
          ["首次", first],
          ["回切", returned],
        ] as const) {
          await info.attach(name + "实时帧", { body: sample.settled, contentType: "image/png" });
          await info.attach(name + "逐帧坐标", {
            body: JSON.stringify({ expected: sample.stable, frames: sample.targetFrames }),
            contentType: "application/json",
          });
          expect
            .soft(
              sample.targetFrames.map(({ rows }) => rows),
              name,
            )
            .toEqual(sample.targetFrames.map(() => sample.stable));
        }
      } finally {
        await cleanUp(
          () => app?.close(),
          () => local?.dispose(),
          () => core?.stop(),
          () => rmSync(root, { recursive: true, force: true }),
        );
      }
    });
  });
}
