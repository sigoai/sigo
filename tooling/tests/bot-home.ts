import { expect, type Locator, type Page } from "@playwright/test";

/** The name of the Bot over the conversation. A press shows or hides Bot home. */
export const botHomeToggle = (page: Page) => page.locator('[data-slot="bot-home-toggle"]');

/** Shows a tab of Bot home beside the conversation, if it is not there yet, and returns Bot home. */
export async function openBotHome(
  page: Page,
  tab: "conversations" | "tasks" | "about" | "settings",
): Promise<Locator> {
  const toggle = botHomeToggle(page);
  if ((await toggle.getAttribute("aria-expanded", { timeout: 30_000 })) !== "true")
    await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  const home = page.locator('[data-slot="bot-home-panel"]');
  await expect(home).toBeVisible({ timeout: 15_000 });
  const wanted = home.locator(`[data-slot="bot-${tab}-tab"]`);
  const back = home.getByRole("button", { name: /^Back to / });
  // A page behind a row has Back in place of the tabs.
  while (!(await wanted.isVisible())) await back.first().click();
  await wanted.click();
  await expect(wanted).toHaveAttribute("aria-selected", "true");
  return home;
}

const SETTINGS_ROWS = {
  asks: "bot-asks-row",
  connectors: "bot-connectors-row",
} as const;

/** Opens a page of Settings from its row. */
export async function openBotSettings(
  page: Page,
  row: keyof typeof SETTINGS_ROWS | "model",
): Promise<Locator> {
  const home = await openBotHome(page, "settings");
  if (row === "model") {
    await home.locator('[data-slot="bot-model-menu"]').click({ timeout: 15_000 });
    await page.getByRole("menuitem", { name: "Another model\u2026" }).click();
  } else {
    await home.locator(`[data-slot="${SETTINGS_ROWS[row]}"]`).click({ timeout: 15_000 });
  }
  return home;
}

/** Opens the rules, the memory, the skills or the Routines of the Bot from About. */
export async function openBotAbout(
  page: Page,
  of: "rules" | "memory" | "skills" | "routines",
): Promise<Locator> {
  const home = await openBotHome(page, "about");
  await home.locator(`[data-slot="bot-${of}-row"]`).click({ timeout: 15_000 });
  return home;
}
