import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { isolatedCore, openPalette, space, writeSpaces } from "./command-palette-fixture.ts";
import { recordDesignShot } from "./design-shot.ts";
import { startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";

const hc = process.env.SIGO_TEST_HC;

test.use({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });

test("browser: Pane names search the live layout and focus the matching pane (SIGO-879)", async ({
  page,
}) => {
  test.skip(!hc, "requires an isolated real hc");
  test.setTimeout(120_000);
  const root = mkdtempSync("/tmp/sigo-palette-pane-name-");
  const socket = join(root, "hc.sock");
  const { start, report, stop } = isolatedCore(root, socket);
  let local: LocalEnvironment | undefined;
  let started = false;
  try {
    const { agent, shell } = start();
    started = true;
    report(agent, "b");
    const layouts = (name?: string) => {
      const namedTab = (id: string, tabName: string, address: string, title?: string) => ({
        id: `tb-${id}`,
        name: tabName,
        root: {
          id: `row-${id}`,
          type: "row",
          children: [
            {
              id: `p-${id}`,
              type: "block",
              content: { terminal: address },
              ...(title && { title }),
            },
          ],
        },
      });
      const main = namedTab("main", "Main", shell, "Token auth notes");
      main.root.children.push({
        id: "p-main-agent",
        type: "block",
        title: "Delivery notes",
        content: { terminal: agent },
      });
      return [
        {
          ...space("sp-review", "Review Space", agent),
          tabs: [namedTab("review", "Review", agent, "Auth refactor")],
        },
        {
          ...space("sp-delivery", "Delivery Space", shell),
          tabs: [main, namedTab("release", "Release", agent, name)],
        },
      ];
    };
    const name = "Token auth spike";
    await writeSpaces(socket, layouts(name));
    local = await startLocalEnvironment({ root, coreSocket: socket });
    await local.signIn(page);
    await page.goto(local.href);
    const sidebar = page.getByRole("complementary", { name: "Sidebar" });
    const inbox = sidebar.locator(`[data-inbox-entry*='"${agent}"']`);
    await expect(inbox).toContainText("palette-agent", { timeout: 20_000 });
    await expect(sidebar.getByRole("button", { name: "Review Space" })).toBeVisible();
    await sidebar.getByRole("button", { name: "Review Space" }).click();
    await expect(page.getByRole("tab", { name: "Review" })).toBeVisible();

    // Wait for the sidebar's existing layout subscription before watching for new requests.
    await expect(sidebar.locator('[data-slot="layout-live"][data-live="true"]')).toHaveCount(1);
    const requests: string[] = [];
    const onRequest = (request: { url: () => string }) => {
      const { pathname } = new URL(request.url());
      if (pathname.startsWith("/api/")) requests.push(pathname);
    };
    page.on("request", onRequest);
    const palette = await openPalette(page);
    const search = palette.getByRole("combobox");
    const terminals = palette.locator('[data-kind="terminal"]');
    const agentRow = terminals.filter({ has: page.getByText("palette-agent", { exact: true }) });
    const subtitle = agentRow.locator('[data-slot="palette-subtitle"]');
    await search.fill("auth");
    await expect(terminals).toHaveCount(2);
    await expect(agentRow).toHaveCount(1);
    await expect(subtitle).toHaveText(/^Auth refactor · /);
    await expect(subtitle.locator("mark")).toHaveText("Auth");
    const shellRow = terminals.filter({ has: page.getByText("palette-shell", { exact: true }) });
    await expect(shellRow.locator('[data-slot="palette-subtitle"]')).toHaveText(
      /^Token auth notes · /,
    );
    await expect(shellRow.locator("mark")).toHaveText("auth");

    for (const theme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: theme });
      await recordDesignShot(page, { board: "DeskPalette", state: { view: "pane-name" }, theme });
    }
    await search.fill("palette-agent");
    await expect(terminals).toHaveCount(1);
    await expect(subtitle).not.toContainText(/Auth refactor|Token auth spike/);

    await search.fill(name);
    await expect(terminals).toHaveCount(1);
    await expect(subtitle).toHaveText(/^Token auth spike · /);
    await search.dispatchEvent("keydown", { key: "Enter", isComposing: true, keyCode: 229 });
    await expect(palette).toBeVisible();
    await expect(search).toBeFocused();
    page.off("request", onRequest);
    expect(requests).toEqual([]);
    await search.press("Enter");
    await expect(palette).toBeHidden();
    await expect(
      page.locator(
        '[data-scene-role="active"] [data-layout-pane="p-release"] [data-slot="pane-card"][data-focused="true"]',
      ),
    ).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole("tab", { name: "Release" })).toBeVisible();
    await expect(inbox).toContainText("palette-agent");

    // Simulate an external client's layout write while the palette is open.
    await openPalette(page);
    const renamed = "发布检查 🚀";
    await search.fill(renamed);
    await expect(terminals).toHaveCount(0);
    await writeSpaces(socket, layouts(renamed));
    await expect(terminals).toHaveCount(1, { timeout: 20_000 });
    await expect(subtitle.locator("mark")).toHaveText(renamed);
    await search.fill(name);
    await expect(terminals).toHaveCount(0);
    await search.fill("Delivery Space");
    await search.press("Tab");
    await expect(palette.getByRole("button", { name: "Leave Delivery Space" })).toBeVisible();
    await search.fill(renamed);
    await expect(terminals).toHaveCount(1);
    await expect(palette.locator("[cmdk-group-heading]")).toHaveText("Tab 2 · Release");
    await writeSpaces(socket, layouts("palette-agent"));
    await search.fill("palette-agent");
    await expect(agentRow).toHaveCount(1);
    await expect(subtitle.locator("mark")).toHaveText("palette-agent");
    await expect(palette.locator("[cmdk-group-heading]")).toHaveText("Tab 2 · Release");
    await search.press("Enter");
    await expect(palette).toBeHidden();
    await expect(
      page.locator(
        '[data-scene-role="active"] [data-layout-pane="p-release"] [data-focused="true"]',
      ),
    ).toBeVisible();

    await openPalette(page);
    await search.fill(renamed);
    await writeSpaces(socket, layouts());
    await expect(terminals).toHaveCount(0, { timeout: 20_000 });
  } finally {
    try {
      await local?.dispose();
    } finally {
      try {
        if (started) stop();
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  }
});
