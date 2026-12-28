import { expect, test, type Page } from "@playwright/test";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import { seedWorkspaces } from "../../apps/server/test/workspaces.ts";
import { signInAs, startAccountSite, type AccountSite } from "./account-fixture.ts";
import { axeViolations } from "./axe-check.ts";
import { sidebarOf, workspacePageRow } from "./web-shell-page.ts";

// The title row of the pages of a Workspace, `Payments / Tasks` (board DeskWorkspaceBar, decision 0227), against a real
// Service without a computer.

test.use({ viewport: { width: 1440, height: 900 } });

const PAGES = ["Tasks", "Projects", "Documents", "Explainers"] as const;
const titleRow = (page: Page) => page.locator('[data-slot="workspace-top-bar"]');
const pageMenu = (page: Page, name: string, workspace = "Payments") =>
  titleRow(page).getByRole("button", { name: `${name}, other pages of ${workspace}` });

async function openPayments(page: Page, site: AccountSite) {
  const d1 = await site.service.d1();
  const owner = await createTestAccount(d1);
  const payments = crypto.randomUUID();
  await seedWorkspaces(d1, owner, [
    { id: payments, name: "Payments", key: "PAY" },
    { id: crypto.randomUUID(), name: "Design Crit", key: "CRIT" },
  ]);
  await signInAs(page, site.service, owner.sessionToken);
  const url = new URL(site.entry);
  url.searchParams.set("workspaces", payments);
  await page.goto(url.href);
}

async function picture(page: Page, name: string) {
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    await page.screenshot({ path: test.info().outputPath(`${name}-${colorScheme}.png`) });
    const violations = await axeViolations(page, '[data-slot="workspace-top-bar"]');
    // The letter of the tile, which is hidden from screen readers, counts as visible text of the switcher.
    expect(violations.filter((each) => !/^label-content.*workspace-switcher/.test(each))).toEqual(
      [],
    );
  }
}

test("names the place, and its Workspace opens the menu of Workspaces", async ({ page }) => {
  const site = await startAccountSite({ bindings: { SIGO_EXPLAINERS_ENABLED: "true" } });
  try {
    await openPayments(page, site);
    const title = titleRow(page).getByRole("heading", { level: 1 });
    await expect(title).toHaveText("Tasks");
    await expect(titleRow(page).getByRole("tab")).toHaveCount(0);
    await expect(pageMenu(page, "Tasks")).toHaveCount(0);
    for (const name of PAGES) {
      await workspacePageRow(page, name).click();
      await expect(title).toHaveText(name);
      await expect(workspacePageRow(page, name)).toHaveAttribute("aria-current", "page");
    }
    await picture(page, "title-row");

    await titleRow(page).getByRole("button", { name: "Payments, switch Workspace" }).click();
    const menu = page.getByRole("menu", { name: "Workspaces" });
    await expect(menu.getByRole("menuitem", { name: "New Workspace…" })).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: "Workspace settings" })).toBeVisible();
    await menu.getByRole("menuitemradio", { name: "Design Crit" }).click();
    await expect(
      titleRow(page).getByRole("button", { name: "Design Crit, switch Workspace" }),
    ).toBeVisible();
    await expect(title).toHaveText("Tasks");
    await expect(
      sidebarOf(page).getByRole("group", { name: "Design Crit" }).getByRole("link"),
    ).toHaveText([/Design Crit/, ...PAGES]);
  } finally {
    await site.dispose();
  }
});

test("while the list is folded, the name of the page opens the others", async ({ page }) => {
  const site = await startAccountSite({ bindings: { SIGO_EXPLAINERS_ENABLED: "true" } });
  try {
    await openPayments(page, site);
    await page.getByRole("button", { name: "Hide sidebar" }).click();
    await pageMenu(page, "Tasks").focus();
    await page.keyboard.press("Enter");
    const menu = page.getByRole("menu", { name: "Payments pages" });
    await expect(menu.getByRole("menuitemradio")).toHaveText([...PAGES]);
    await expect(menu.getByRole("menuitemradio", { name: "Tasks" })).toBeChecked();
    await page.screenshot({ path: test.info().outputPath("page-menu.png") });
    await menu.getByRole("menuitemradio", { name: "Explainers" }).click();
    await expect(page).toHaveURL(/tab=explainers/);
    await expect(page.getByText("No Explainers shared in this Workspace")).toBeVisible();
    await expect(pageMenu(page, "Explainers")).toBeFocused();
    await picture(page, "folded");
    await page.goBack();
    await expect(pageMenu(page, "Tasks")).toBeVisible();

    await page.getByRole("button", { name: "Show sidebar" }).click();
    await expect(titleRow(page).getByRole("heading", { level: 1 })).toHaveText("Tasks");
    await expect(pageMenu(page, "Tasks")).toHaveCount(0);

    // A narrow window folds the list by itself.
    await page.setViewportSize({ width: 700, height: 800 });
    await pageMenu(page, "Tasks").click();
    await menu.getByRole("menuitemradio", { name: "Documents" }).click();
    await expect(pageMenu(page, "Documents")).toBeVisible();
    await page.screenshot({ path: test.info().outputPath("narrow.png") });
  } finally {
    await site.dispose();
  }
});
