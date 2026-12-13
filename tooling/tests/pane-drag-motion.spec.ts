// Pane drag under reduced motion: zones cross-fade and panes settle immediately without positional interpolation.
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { cleanUp, layoutRpc, startCore } from "./core-fixture.ts";
import { startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";
import { checkMarked, markPanes, readDocument } from "./pane-drag-fixture.ts";
import { waitForScene } from "./scene-fixture.ts";

test("reduced motion drag-rearrange cross-fades zones and settles immediately without positional interpolation (SIGO-439)", async ({
  page,
}) => {
  test.setTimeout(90_000);
  const root = mkdtempSync("/tmp/sigo-pane-drag-reduced-");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let local: LocalEnvironment | undefined;
  try {
    core = await startCore(join(root, "core"), "drag-rm-left", undefined, {
      extraTerminals: ["drag-rm-right"],
    });
    const { probe, socketPath } = core;
    const [rightAddress] = core.extraAddresses;
    if (!rightAddress) throw new Error("Missing second terminal address");

    const reply = await layoutRpc(socketPath, "doc.set", {
      version: 0,
      value: {
        spaces: [
          {
            id: "sp-rm",
            name: "ReducedMotion",
            folder: "",
            tabs: [
              {
                id: "tb-rm",
                name: "Main",
                root: {
                  id: "tb-rm",
                  type: "row",
                  children: [
                    {
                      id: "p-left",
                      type: "block",
                      title: "Left Pane",
                      size: { weight: 3 },
                      content: { terminal: "t7" },
                    },
                    {
                      id: "p-right",
                      type: "block",
                      title: "Right Pane",
                      size: { weight: 1 },
                      content: { terminal: rightAddress },
                    },
                  ],
                },
              },
            ],
          },
        ],
      },
    });
    expect(reply.result).toEqual({ version: 1 });

    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width: 1440, height: 900 });
    local = await startLocalEnvironment({ root, coreSocket: socketPath });
    await local.signIn(page);
    await page.goto(local.href);

    const pane = (id: string) => page.locator(`[data-layout-pane="${id}"]`);
    const head = (id: string) => pane(id).locator('[data-slot="pane-card-head"]');

    await waitForScene(page, { until: "interactive", target: pane("p-left") });
    await expect(pane("p-right")).toBeVisible();
    await pane("p-left").locator("canvas").first().click();
    await page.keyboard.type("a");
    await expect.poll(async () => (await probe()).keys).toBe("61");
    await markPanes(page, ["p-left", "p-right"]);

    const before = await probe();
    const beforeGridLabel = await pane("p-left").locator('[data-slot="pane-grid"]').textContent();
    const leftBoxBefore = await pane("p-left").boundingBox();
    const rightBoxBefore = await pane("p-right").boundingBox();
    const rightHead = await head("p-right").boundingBox();
    if (!leftBoxBefore || !rightBoxBefore || !rightHead) {
      throw new Error("Pane geometry unavailable before reduced-motion drag");
    }

    // Drag across top edge -> center swap (verifies overlay cross-fade transitions cleanly under reduced motion), then drop.
    await page.mouse.move(rightHead.x + 80, rightHead.y + rightHead.height / 2);
    await page.mouse.down();
    await page.mouse.move(leftBoxBefore.x + leftBoxBefore.width / 2, leftBoxBefore.y + 40, {
      steps: 8,
    });
    await expect(
      page.locator('[data-slot="pane-drop-zone"][aria-label="Drop above this pane"]'),
    ).toBeVisible();
    await page.mouse.move(
      leftBoxBefore.x + leftBoxBefore.width / 2,
      leftBoxBefore.y + leftBoxBefore.height / 2,
      { steps: 8 },
    );
    await expect(
      page.locator('[data-slot="pane-drop-zone"][aria-label="Swap with this pane"]'),
    ).toBeVisible();
    await page.mouse.up();

    // Under reduced motion, pane rects snap immediately to their swapped positions with zero remount.
    await expect
      .poll(async () => {
        const left = await pane("p-left").boundingBox();
        const right = await pane("p-right").boundingBox();
        return Boolean(
          left &&
          right &&
          Math.abs(right.x - leftBoxBefore.x) < 2 &&
          Math.abs(left.x - rightBoxBefore.x) < 2 &&
          Math.abs(right.width - leftBoxBefore.width) < 2 &&
          Math.abs(left.width - rightBoxBefore.width) < 2,
        );
      })
      .toBe(true);
    await expect.poll(async () => (await readDocument(socketPath)).version).toBe(2);
    expect(await checkMarked(page, ["p-left", "p-right"])).toEqual([true, true]);
    await expect
      .poll(() => pane("p-left").locator('[data-slot="pane-grid"]').textContent())
      .not.toBe(beforeGridLabel);

    if (before.winches !== undefined) {
      await expect.poll(async () => (await probe()).grid[0]).toBeLessThan(before.grid[0]);
      await page.waitForTimeout(150);
      const after = await probe();
      expect(after.winches).toBe(before.winches + 1);
    }
  } finally {
    await cleanUp(
      () => local?.dispose(),
      () => core?.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});
