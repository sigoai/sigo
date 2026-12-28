import type { Page } from "@playwright/test";

/** Opens one filter of the Task list: a submenu, or for Assignee, Status and Labels their picker. */
export async function openTaskFilter(page: Page, name: string): Promise<void> {
  await page.getByRole("button", { name: "Filter", exact: true }).click();
  const item = page
    .getByRole("menu", { name: "Filter" })
    .getByRole("menuitem", { name, exact: true });
  await item.press(["Assignee", "Status", "Labels"].includes(name) ? "Enter" : "ArrowRight");
}

/** The tab of one View in the Task list. */
export function taskViewTab(page: Page, name: string) {
  return page.getByRole("navigation", { name: "Views" }).getByRole("button", { name, exact: true });
}
