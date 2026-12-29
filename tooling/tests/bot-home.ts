import { expect, type Locator, type Page } from "@playwright/test";

/** Shows Conversations, Tasks or Settings beside the conversation, if it is not there yet, and returns what stands there. */
export async function openBotHome(
  page: Page,
  tab: "conversations" | "tasks" | "settings",
): Promise<Locator> {
  const button = page.locator(`[data-slot="bot-${tab}-button"]`);
  // Pressing the word of what is open closes it.
  if ((await button.getAttribute("aria-pressed", { timeout: 30_000 })) !== "true")
    await button.click();
  await expect(button).toHaveAttribute("aria-pressed", "true");
  const home = page.locator('[data-slot="bot-home-panel"]');
  await expect(home).toBeVisible({ timeout: 15_000 });
  return home;
}

const SETTINGS_ROWS = {
  asks: "bot-asks-row",
  connectors: "bot-connectors-row",
  routines: "bot-routines-row",
  knowledge: "bot-knowledge-open",
} as const;

/** Opens a page of Settings from its row. `Settings` itself must be closed, or show its rows. */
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

/** Opens the rules, the memory or the skills of the Bot. */
export async function openBotKnowledge(
  page: Page,
  of: "rules" | "memory" | "skills",
): Promise<Locator> {
  const home = await openBotSettings(page, "knowledge");
  await home.locator(`[data-slot="bot-knowledge-row"][data-of="${of}"]`).click();
  return home;
}
