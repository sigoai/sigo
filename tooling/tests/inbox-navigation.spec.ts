import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test as base, type Locator, type Page } from "@playwright/test";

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

function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/** Lets the real read reach Companion and holds browser delivery only after obtaining the response. */
async function holdLayout(page: Page) {
  const intercepted = gate();
  const release = gate();
  await page.route("**/api/layout", async (route) => {
    const response = await route.fetch();
    intercepted.resolve();
    await release.promise;
    await route.fulfill({ response });
  });
  return { intercepted: intercepted.promise, release: release.resolve };
}

test("Inbox opens in a browser tab and reuses the existing layout while a poll is held", async ({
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
    await expect(page.locator('[data-slot="layout-live"]')).toHaveAttribute("data-live", "false");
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
  const reading = await holdLayout(page);
  try {
    await reading.intercepted;
    await entry.click();
    await expect(page).toHaveURL(/space=target/);
    await expect(
      page.getByRole("region", { name: "route-ask terminal" }).locator("textarea"),
    ).toBeFocused();
    await page.keyboard.press("b");
    await page.keyboard.press("Enter");
    await expect(entry).toHaveAttribute("data-group", "attention");
  } finally {
    reading.release();
    await page.unrouteAll({ behavior: "wait" });
  }
});

for (const first of ["首读", "推送"] as const) {
  test(`Inbox 首次布局尚未返回时立即反馈，${first}先到就交接`, async ({ page, inbox }) => {
    const { entry, href } = inbox;
    const reading = await holdLayout(page);
    const watch = gate();
    await page.route("**/api/layout/watch", async (route) => {
      await watch.promise;
      await route.continue();
    });
    try {
      await page.goto(href);
      await expect(entry).toBeVisible();
      await reading.intercepted;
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
      if (first === "首读") reading.release();
      else watch.resolve();
      await expect(page).toHaveURL(/space=target/);
      await expect(
        page.getByRole("region", { name: "route-ask terminal" }).locator("textarea"),
      ).toBeFocused();
    } finally {
      reading.release();
      watch.resolve();
      await page.unrouteAll({ behavior: "wait" });
    }
  });
}

// ADR-0028: local terminals stay mounted, so opening a local target from Inbox renders in-place on the same frame
// with no "cold target" waiting window (legacy full handoff was removed). What we guard here happens afterward: if an
// external client moves or removes the target terminal, a delayed old poll cannot resurrect the stale layout (target Space).
test.describe("就地呈现后布局在外部改变", () => {
  for (const change of ["移动", "移除"] as const) {
    test(`Inbox 打开后外部${change}终端，迟到的轮询不覆盖新布局`, async ({ page, inbox }) => {
      const { ask, shell, socket, entry } = inbox;
      await entry.click();
      await expect(page).toHaveURL(/space=target/);
      await expect(
        page.getByRole("region", { name: "route-ask terminal" }).locator("textarea"),
      ).toBeFocused();
      const layout = await holdLayout(page);
      try {
        // Held layout was fetched before the external change: it is stale by the time it is released.
        await layout.intercepted;
        const source = space("source", "Source", shell);
        const spaces = change === "移动" ? [source, space("moved", "Moved", ask)] : [source];
        await writeSpaces(socket, spaces);
        await expect(page.locator('[data-space-id="target"]')).toHaveCount(0, { timeout: 10_000 });
        const stale = page.waitForResponse(
          (reply) => new URL(reply.url()).pathname === "/api/layout",
        );
        layout.release();
        await stale;
        await page.waitForTimeout(500);
        await expect(page.locator('[data-space-id="target"]')).toHaveCount(0);
        await expect(page).not.toHaveURL(/space=target/);
        if (change === "移动") {
          await expect(page.locator('[data-space-id="moved"]')).toHaveCount(1);
          await entry.click();
          await expect(page).toHaveURL(/space=moved/);
          await expect(
            page.getByRole("region", { name: "route-ask terminal" }).locator("textarea"),
          ).toBeFocused();
        } else {
          await page.getByRole("button", { name: "Jump to terminal or Space" }).click();
          const palette = page.getByRole("dialog", { name: "Command palette" });
          await palette.getByPlaceholder("Search terminals, Spaces, or commands").fill("route-ask");
          await palette.getByRole("option", { name: /^route-ask/ }).click();
          await expect(page.getByRole("dialog", { name: "route-ask peek" })).toBeVisible();
          await expect(page).not.toHaveURL(/space=target/);
        }
      } finally {
        layout.release();
        await page.unrouteAll({ behavior: "wait" });
      }
    });
  }
});

test("Inbox 条目变化只重画相关窗格，不重渲染常挂的标签面板（SIGO-298 偏差 3）", async ({
  page,
  inbox,
}) => {
  const { ask, entry } = inbox;
  const attentionBar = page.locator('[data-slot="pane-attention"]');
  // Target Space stays mounted in the background: its Pane has a hidden "Needs you" bar that must clear when status changes.
  await expect(attentionBar).toHaveCount(1);
  await expect(entry).toHaveAttribute("data-group", "attention");
  const commits = () =>
    page.evaluate(() => {
      const counts = Reflect.get(window, "sigoPanelCommits") as Map<string, number> | undefined;
      return Object.fromEntries(counts ?? []);
    });
  // Take baseline after the initial screen settles: only the Inbox entry changes afterward.
  await page.waitForTimeout(1500);
  const before = await commits();
  expect(Object.keys(before)).toHaveLength(2);
  inbox.report(ask, "w");
  await expect(entry).not.toHaveAttribute("data-group", "attention", { timeout: 10_000 });
  await expect(attentionBar).toHaveCount(0);
  await page.waitForTimeout(500);
  expect(await commits()).toEqual(before);
});
