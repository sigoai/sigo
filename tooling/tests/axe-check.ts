import { createRequire } from "node:module";

import type { Page } from "@playwright/test";

const source = createRequire(import.meta.url).resolve("axe-core/axe.min.js");

/** The rules that the part of the page under `selector` breaks, with the elements that break them. */
export async function axeViolations(page: Page, selector: string): Promise<string[]> {
  await page.addScriptTag({ path: source });
  return page.evaluate(async (root) => {
    const axe = Reflect.get(window, "axe") as typeof import("axe-core");
    const { violations } = await axe.run(root);
    return violations.flatMap(({ id, nodes }) => nodes.map(({ html }) => `${id}: ${html}`));
  }, selector);
}
