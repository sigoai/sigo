import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test as base, type Locator } from "@playwright/test";

import { LayoutService } from "../../packages/daemon-protocol/src/index.ts";
import { installApiProbe } from "./api-probe.ts";
import { startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";
import { isolatedCore, space, writeSpaces } from "./workbench-route-fixture.ts";

interface InboxScene {
  socket: string;
  report(address: string, command: string): void;
  ask: string;
  shell: string;
  entry: Locator;
  href: string;
}

const test = base.extend<{ inbox: InboxScene }>({
  inbox: async ({ page }, use) => {
    test.skip(!process.env.SIGO_TEST_HC, "需要隔离的真实 hc");
    const root = mkdtempSync("/tmp/sigo-inbox-handoff-");
    const socket = join(root, "hc.sock");
    const core = isolatedCore(root, socket);
    let local: LocalEnvironment | undefined;
    try {
      const { ask, shell } = core.start();
      await writeSpaces(socket, [space("source", "Source", shell), space("target", "Target", ask)]);
      core.report(ask, "b");
      local = await startLocalEnvironment({ root, coreSocket: socket });
      await local.signIn(page);
      await page.goto(local.href);
      const entry = page.locator(`[data-slot="inbox-row"][data-inbox-entry*='"${ask}"']`);
      await expect(entry).toBeVisible();
      await expect(page.locator('[data-slot="layout-live"]')).toHaveAttribute("data-live", "true");
      await expect(page.getByRole("region", { name: "Terminal screen" })).toBeVisible();
      await use({ socket, ask, shell, entry, href: local.href, report: core.report });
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

test("Inbox opens in a browser tab and the original tab retains live layout", async ({
  page,
  inbox,
}) => {
  const { ask, entry, href } = inbox;
  const popup = page.context().waitForEvent("page");
  await entry.click({ modifiers: ["ControlOrMeta"] });
  const other = await popup;
  try {
    await other.bringToFront();
    await expect(other).toHaveURL(/space=target/);
    const target = other.getByRole("region", { name: "route-ask terminal" });
    await expect(target.locator("textarea")).toBeFocused();
    await expect(other.locator(".terminal-peek")).toHaveCount(0);
    await expect(page).toHaveURL(href);
    await other.keyboard.press("w");
    await other.keyboard.press("Enter");
    await page.bringToFront();
    await expect(page.locator('[data-slot="layout-live"]')).toHaveAttribute("data-live", "true");
    await writeSpaces(inbox.socket, [
      space("source", "更新后的 Source", inbox.shell),
      space("target", "Target", ask),
    ]);
    await expect(page.getByRole("button", { name: "更新后的 Source" })).toBeVisible({
      timeout: 10000,
    });
    await expect(
      page.getByRole("region", { name: "In progress" }).getByRole("link", { name: /route-ask/ }),
    ).toBeVisible({ timeout: 10000 });
    await expect(page).toHaveURL(href);
  } finally {
    await other.close();
  }
  await expect(page.locator('[data-slot="layout-live"]')).toHaveAttribute("data-live", "true");
  await entry.click();
  await expect(page).toHaveURL(/space=target/);
  await expect(
    page.getByRole("region", { name: "route-ask terminal" }).locator("textarea"),
  ).toBeFocused();
  await page.keyboard.press("b");
  await page.keyboard.press("Enter");
  await expect(entry).toHaveAttribute("data-group", "attention");
});

for (const first of ["initial read", "topic publication"] as const) {
  test(`Inbox shows immediate feedback while the ${first} supplies the first layout`, async ({
    page,
    inbox,
  }) => {
    const { entry, href } = inbox;
    const probe = await installApiProbe(page, {
      initialHold: { path: LayoutService.method.readLayout.path },
      initialTopicHold: LayoutService.method.watchLayout.path,
    });
    try {
      await page.goto(href);
      await expect(entry).toBeVisible();
      await expect.poll(probe.held).toBeGreaterThan(0);
      const opening = page.getByRole("status").filter({ hasText: "Opening" });
      await expect(opening).toHaveCount(0);
      const firstFrame = entry.evaluate(
        (element) =>
          new Promise<boolean>((read) => {
            element.addEventListener(
              "click",
              () =>
                requestAnimationFrame(() => {
                  const statuses = document.querySelectorAll<HTMLElement>('[role="status"]');
                  read(
                    [...statuses].some(
                      (status) =>
                        status.innerText.includes("Opening") &&
                        status.getBoundingClientRect().width > 0,
                    ),
                  );
                }),
              { once: true },
            );
          }),
      );
      await entry.click();
      expect(await firstFrame).toBe(true);
      await expect(opening).toBeVisible();
      await expect(entry).toBeVisible();
      expect(page.url()).toBe(href);
      if (first === "initial read") await probe.release();
      else await probe.releaseTopicOpens();
      await expect(page).toHaveURL(/space=target/);
      await expect(
        page.getByRole("region", { name: "route-ask terminal" }).locator("textarea"),
      ).toBeFocused();
    } finally {
      await probe.release();
      await probe.releaseTopicOpens();
    }
  });
}

// ADR-0028: local terminals stay mounted, so opening a local target from Inbox renders in-place on the same frame
// with no "cold target" waiting window (legacy full handoff was removed). What we guard here happens afterward: if an
// external client moves or removes the target terminal, an older publication cannot resurrect the target Space.
test.describe("External layout changes after opening an Inbox entry", () => {
  for (const change of ["move", "remove"] as const) {
    test(`A late publication cannot undo an external terminal ${change}`, async ({
      page,
      inbox,
    }) => {
      const { ask, shell, socket, entry } = inbox;
      const probe = await installApiProbe(page, { observeTopicStates: true });
      await page.reload();
      await expect(page.locator('[data-slot="layout-live"]')).toHaveAttribute("data-live", "true");
      await entry.click();
      await expect(page).toHaveURL(/space=target/);
      await expect(
        page.getByRole("region", { name: "route-ask terminal" }).locator("textarea"),
      ).toBeFocused();
      await probe.holdTopicState(LayoutService.method.watchLayout.path);
      try {
        // Deliver a newer publication after holding a layout that still includes the target.
        const source = space("source", "Source", shell);
        await writeSpaces(socket, [source, space("target", "Pending target", ask)]);
        await expect.poll(probe.heldTopicStates).toBe(1);
        const spaces = change === "move" ? [source, space("moved", "Moved", ask)] : [source];
        await writeSpaces(socket, spaces);
        await expect(page.locator('[data-space-id="target"]')).toHaveCount(0, { timeout: 10_000 });
        await probe.releaseTopicStates();
        await page.waitForTimeout(500);
        await expect(page.locator('[data-space-id="target"]')).toHaveCount(0);
        await expect(page).not.toHaveURL(/space=target/);
        if (change === "move") {
          await expect(page.locator('[data-space-id="moved"]')).toHaveCount(1);
          await entry.click();
          await expect(page).toHaveURL(/space=moved/);
          await expect(
            page.getByRole("region", { name: "route-ask terminal" }).locator("textarea"),
          ).toBeFocused();
        } else {
          await page.getByRole("button", { name: "Jump to terminal or Space" }).click();
          const palette = page.getByRole("dialog", { name: "Command palette" });
          await palette.getByPlaceholder("Search or run a command").fill("route-ask");
          await palette.getByRole("option", { name: /^route-ask/ }).click();
          await expect(page.getByRole("dialog", { name: "route-ask peek" })).toBeVisible();
          await expect(page).not.toHaveURL(/space=target/);
        }
      } finally {
        await probe.releaseTopicStates();
      }
    });
  }
});

test("Inbox 条目变化只重画相关窗格，不重渲染常挂的标签面板（SIGO-298 偏差 3）", async ({
  page,
  inbox,
}) => {
  const { ask, entry } = inbox;
  // ADR-0049: the target Space is not shown, so it has no Pane DOM; its "Needs you" state is the Inbox entry's group.
  await expect(entry).toHaveAttribute("data-group", "attention");
  const commits = () =>
    page.evaluate(() => {
      const counts = Reflect.get(window, "sigoPanelCommits") as Map<string, number> | undefined;
      return Object.fromEntries(counts ?? []);
    });
  // Take baseline after the initial screen settles: only the Inbox entry changes afterward.
  await page.waitForTimeout(1500);
  const before = await commits();
  // Only the shown Tab's panel renders (ADR-0049); it must not re-render when an Inbox entry of another Space changes.
  expect(Object.keys(before).length).toBeGreaterThan(0);
  inbox.report(ask, "w");
  await expect(entry).not.toHaveAttribute("data-group", "attention", { timeout: 10_000 });
  await page.waitForTimeout(500);
  expect(await commits()).toEqual(before);
});
