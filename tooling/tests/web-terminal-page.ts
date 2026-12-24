import { expect, type Locator, type Page } from "@playwright/test";

// The terminal page of the Web workbench, as the specs with a real core see it.

/** Opens a terminal of the computer page that is shown, and waits for its live screen. */
export async function openTerminal(page: Page, address = "t7") {
  await page.getByRole("list", { name: "Terminals" }).getByRole("link", { name: address }).click();
  await expect(page.getByRole("status").filter({ hasText: "Observing" }).first()).toBeVisible({
    timeout: 20_000,
  });
}

/** The focused pane of the tab in front. */
export const focusedPane = (page: Page) =>
  page.locator("[data-slot=pane][data-focused=true]").filter({ visible: true });

/** A page with one terminal, or one pane of a page with several. */
type Place = Page | Locator;

export const viewport = (page: Place) => page.getByRole("region", { name: "Terminal screen" });
export const canvas = (page: Place) => viewport(page).locator("canvas");

/** The text the renderer of its canvas has drawn, one string per row. */
export async function rows(page: Place): Promise<string[]> {
  const text = await canvas(page)
    .evaluate(async (element) => {
      const host = Reflect.get(window, "sigoTerminalScreen") as
        | { screenText(canvas: Element): Promise<string | undefined> }
        | undefined;
      if (!host) throw new Error("Rebuild with `pnpm build:test`: the page has no screen hook.");
      return host.screenText(element);
    })
    .catch((error: unknown) => {
      if (String(error).includes("build:test")) throw error;
      return undefined;
    });
  return text?.split("\n") ?? [];
}

export const screen = async (page: Place) => (await rows(page)).join("\n");
