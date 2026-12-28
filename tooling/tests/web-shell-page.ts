import { expect, type Page } from "@playwright/test";

// Page object of the browser workbench frame (`apps/web/src/features/shell/web-shell.tsx`).

/** The list of the place in front. */
export function sidebarOf(page: Page) {
  return page.getByRole("complementary", { name: "Sidebar" });
}

export const navigationOf = (page: Page) => page.getByRole("navigation", { name: "Main" });

export type PlaceName = "Bots" | "Terminals" | "Workspaces";

/** The icon of a place. Its name also says how many things wait there. */
export const placeIcon = (page: Page, name: PlaceName) =>
  navigationOf(page).getByRole("link", { name: new RegExp(`^${name}(,|$)`) });

export async function openPlace(page: Page, name: PlaceName) {
  await placeIcon(page, name).click();
  await expect(placeIcon(page, name)).toHaveAttribute("aria-current", "page");
}

/** The mark of Sigo leads home: to Bots, and there to the Bot that waits longest or was open last. */
export const openHome = (page: Page) =>
  navigationOf(page).getByRole("link", { name: "Sigo, Bots" }).click();

/** Home while there is no Bot to open: it says why. */
export const noBotToOpen = (page: Page) => page.locator('[data-slot="bots-home"]');

export const myComputers = (page: Page) => page.getByRole("heading", { name: "My computers" });

/** The address of My computers for an account whose home is `entry`. */
export function computersEntry(entry: string): string {
  const url = new URL(entry);
  url.pathname = "/computers";
  return url.href;
}

/** My computers, from the menu of a computer. */
export async function openMyComputers(page: Page) {
  await openPlace(page, "Terminals");
  await sidebarOf(page)
    .locator('[data-slot="computer-branch"]')
    .getByRole("link")
    .first()
    .click({ button: "right" });
  await page.getByRole("menuitem", { name: "My computers" }).click();
  await expect(myComputers(page)).toBeVisible();
}

/** From the page of a computer to the Bots, once that computer has answered this browser. */
export async function openBots(page: Page) {
  await expect(page.locator('[data-slot="computer-surface"][data-connected="true"]')).toBeVisible({
    timeout: 20_000,
  });
  await openPlace(page, "Bots");
}

/** `Next that needs you`, from the command palette. */
export async function next(page: Page) {
  await sidebarOf(page)
    .getByRole("button", { name: /^Search/ })
    .click();
  const palette = page.getByRole("dialog", { name: "Command palette" });
  await palette.getByRole("combobox").fill("Next that needs you");
  await palette.getByRole("option", { name: /Next that needs you/ }).click();
  await expect(palette).toHaveCount(0);
}

export async function openNewBot(page: Page) {
  await sidebarOf(page).getByRole("button", { name: "New Bot" }).click();
}

async function chooseInAccountMenu(page: Page, item: string) {
  await navigationOf(page)
    .getByRole("button", { name: /^Account: / })
    .click();
  await page.getByRole("menuitem", { name: item, exact: true }).click();
}

export const signOutFromSidebar = (page: Page) => chooseInAccountMenu(page, "Sign out");
export const openSettings = (page: Page) => chooseInAccountMenu(page, "Settings");

/** The row of one page of the open Workspace, in the list beside it. */
export const workspacePageRow = (
  page: Page,
  name: "Tasks" | "Projects" | "Documents" | "Explainers",
) =>
  sidebarOf(page)
    .locator('[data-slot="workspace-page-row"]')
    .filter({ has: page.getByText(name, { exact: true }) });

/** The person's own Explainers, last in the list of Workspaces. */
export async function openMyExplainers(page: Page) {
  await openPlace(page, "Workspaces");
  await sidebarOf(page).getByRole("link", { name: "My Explainers", exact: true }).click();
}
