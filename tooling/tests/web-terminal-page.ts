import { expect, test, type Locator, type Page } from "@playwright/test";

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

export const observing = (page: Place) => page.getByRole("status").filter({ hasText: "Observing" });
export const waitingForConnection = (page: Place) =>
  page.getByRole("status").filter({ hasText: /Reconnecting|is offline/ });
export const input = (page: Place) => page.getByRole("textbox", { name: "Terminal input" });

export async function takeControl(page: Page) {
  await viewport(page).click();
  await expect(observing(page)).toHaveCount(0);
}

/**
 * The grid that the page draws, when less than one cell of its pane is left over. The caret's size in
 * CSS is rounded, so it cannot tell alone how many cells fit.
 */
export async function paneGrid(page: Page): Promise<string> {
  const [pane, cells, caret] = await Promise.all([
    viewport(page).evaluate(({ clientWidth, clientHeight }) => ({ clientWidth, clientHeight })),
    canvas(page).evaluate((element: HTMLCanvasElement) => ({
      width: element.width,
      height: element.height,
    })),
    input(page).evaluate((element) => {
      const { width, height } = element.getBoundingClientRect();
      return { width, height };
    }),
  ]);
  const left = [pane.clientWidth - cells.width, pane.clientHeight - cells.height] as const;
  if (left[0] < 0 || left[1] < 0 || left[0] > caret.width + 1 || left[1] > caret.height + 1)
    return `the screen leaves ${left.join("x")} px`;
  return `${Math.round(cells.width / caret.width)}x${Math.round(cells.height / caret.height)}`;
}

export async function paste(page: Page, text: string) {
  await page.evaluate((value) => navigator.clipboard.writeText(value), text);
  await page.keyboard.press("Meta+V");
}

/** Every Mac has WebGPU, the CI machines too, so there a missing adapter is a failure and no skip. */
export function skipWithoutWebGpu(missing: boolean): void {
  if (process.platform === "darwin") expect(missing, "no WebGPU adapter").toBe(false);
  test.skip(missing, "This browser has no WebGPU adapter.");
}
