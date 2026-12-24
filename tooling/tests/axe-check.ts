import type { Page } from "@playwright/test";
import axe from "axe-core";

/** The rules that the part of the page under `selector` breaks, with the elements that break them. */
export async function axeViolations(page: Page, selector: string): Promise<string[]> {
  // Evaluated, because the content security policy of the app refuses an added script.
  await page.evaluate(axe.source);
  return page.evaluate(async (root) => {
    const engine = Reflect.get(window, "axe") as typeof import("axe-core");
    const { violations } = await engine.run(root);
    return violations.flatMap(({ id, nodes }) => nodes.map(({ html }) => `${id}: ${html}`));
  }, selector);
}
