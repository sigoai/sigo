import type { Page } from "@playwright/test";

// Page object of the browser workbench frame (`apps/web/src/features/shell/web-shell.tsx`).

export function sidebarOf(page: Page) {
  return page.getByRole("complementary", { name: "Sidebar" });
}

async function chooseInAccountMenu(page: Page, item: string) {
  await sidebarOf(page)
    .getByRole("button", { name: /^Account: / })
    .click();
  await page.getByRole("menuitem", { name: item, exact: true }).click();
}

export const signOutFromSidebar = (page: Page) => chooseInAccountMenu(page, "Sign out");
export const openSettings = (page: Page) => chooseInAccountMenu(page, "Settings");
