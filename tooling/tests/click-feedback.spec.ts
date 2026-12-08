import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test as base, type Locator } from "@playwright/test";

import {
  localPresizes,
  startLocalEnvironment,
  type LocalEnvironment,
} from "./local-environment.ts";
import { isolatedCore, space, tab, writeSpaces } from "./workbench-route-fixture.ts";

// ADR-0025 amendment: Inbox, Space, and Tab update selection background (`data-selected`) on the next frame after click,
// while the main area and screen-reader selection (`aria-*`) follow once the window handoff publishes (instant since SIGO-295, no observe gate to hold).
// Since SIGO-299 a click on a terminal whose PTY is not yet at its pane size holds sidebar and main area together for up to 150 ms
// while the program redraws (covered by presize.spec); this spec covers the settled window, where background terminals are presized.

interface Scene {
  ask: string;
  extra: string;
}

const test = base.extend<{ scene: Scene }>({
  scene: async ({ page }, use) => {
    test.skip(!process.env.SIGO_TEST_HC, "需要隔离的真实 hc");
    const root = mkdtempSync("/tmp/sigo-click-feedback-");
    const socket = join(root, "hc.sock");
    const core = isolatedCore(root, socket);
    let local: LocalEnvironment | undefined;
    try {
      const { ask, shell } = core.start();
      const extra = core.late("route-extra");
      await writeSpaces(socket, [
        {
          id: "source",
          name: "Source",
          folder: "",
          tabs: [tab("one", "One", shell), tab("two", "Two", extra)],
        },
        space("target", "Target", ask),
      ]);
      core.report(ask, "b");
      local = await startLocalEnvironment({ root, coreSocket: socket });
      await local.signIn(page);
      await page.goto(local.href);
      await expect(page.locator('[data-slot="layout-live"]')).toHaveAttribute("data-live", "true");
      await expect(page.getByRole("region", { name: "Terminal screen" })).toBeVisible();
      await expect(page.locator('[data-space-id="source"]')).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      // Window geometry settles, then background terminals are presized to their panes (SIGO-299): wait until core holds those sizes.
      await expect
        .poll(
          async () => {
            const presizes = await localPresizes(page);
            return [ask, extra].every((address) => {
              const presize = presizes.findLast((entry) => entry.address === address);
              return presize && core.grid(address).join() === [presize.cols, presize.rows].join();
            });
          },
          { timeout: 15_000 },
        )
        .toBe(true);
      await use({ ask, extra });
    } finally {
      try {
        await local?.dispose();
      } finally {
        try {
          core.stop();
        } finally {
          rmSync(root, { recursive: true, force: true });
        }
      }
    }
  },
});

/** Read entry state on the second frame after click: within the next committable display frame. */
function afterTwoFrames(target: Locator, read: string) {
  return target.evaluate(
    (element, selector) =>
      new Promise<{ selected: string[]; aria: string[] }>((resolve) => {
        element.addEventListener(
          "click",
          () =>
            requestAnimationFrame(() =>
              requestAnimationFrame(() => {
                const nodes = [...document.querySelectorAll<HTMLElement>(selector)];
                const key = (node: HTMLElement) =>
                  node.dataset.spaceId ??
                  node.dataset.workspaceTab ??
                  node.dataset.inboxEntry ??
                  "";
                resolve({
                  selected: nodes.filter((node) => node.hasAttribute("data-selected")).map(key),
                  aria: nodes
                    .filter((node) =>
                      ["aria-current", "aria-pressed", "aria-selected"].some((name) => {
                        const value = node.getAttribute(name);
                        return value !== null && value !== "false";
                      }),
                    )
                    .map(key),
                });
              }),
            ),
          { once: true },
        );
      }),
    read,
  );
}

test("Tab 点击后第二帧切换底色，读屏选中态随后跟上", async ({ page, scene: _scene }) => {
  const two = page.locator('[data-workspace-tab="tb-two"]');
  const frame = afterTwoFrames(two, "[data-workspace-tab]");
  await two.click();
  expect((await frame).selected).toEqual(["tb-two"]);
  await expect(two).toHaveAttribute("aria-selected", "true");
  await expect(two).toHaveAttribute("data-selected", "true");
});

test("Space 点击后第二帧切换底色，读屏选中态随后跟上", async ({ page, scene: _scene }) => {
  const target = page.locator('[data-space-id="target"]');
  const frame = afterTwoFrames(target, '[data-slot="space-row"]');
  await target.click();
  expect((await frame).selected).toEqual(["target"]);
  await expect(target).toHaveAttribute("aria-pressed", "true");
  await expect(target).toHaveAttribute("data-selected", "true");
});

test("Inbox 点击后第二帧切换底色，旧的当前行让出底色", async ({ page, scene }) => {
  const entry = page.locator(`[data-slot="inbox-row"][data-inbox-entry*='"${scene.ask}"']`);
  await expect(entry).toBeVisible();
  const frame = afterTwoFrames(entry, '[data-slot="inbox-row"]');
  await entry.click();
  const { selected } = await frame;
  expect(selected).toEqual([await entry.getAttribute("data-inbox-entry")]);
  await expect(entry).toHaveAttribute("aria-current", "true");
  await expect(entry).toHaveAttribute("data-selected", "true");
});
