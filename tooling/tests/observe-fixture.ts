// Observing fixture: Relay/Local workbench helpers, a deferred-cleanup test fixture, and pane controls.
import { expect, test as base, type Locator, type Page } from "@playwright/test";

import { cleanUp } from "./core-fixture.ts";
import type { LinkedEnvironment } from "./linked-environment.ts";
import type { LocalEnvironment } from "./local-environment.ts";

/** Open this computer via Relay as the account owner. */
export async function openComputer(
  linked: LinkedEnvironment,
  page: Page,
  href = linked.remoteHref,
) {
  await linked.signIn(page);
  await page.goto(href);
}

/** Open the Local workbench as the Local owner (one shared local session per BrowserContext). */
export async function openLocal(local: LocalEnvironment, page: Page, href = local.href) {
  await local.signIn(page);
  await page.goto(href);
}

/**
 * `defer` registers a cleanup step that runs in fixture teardown, newest first. Playwright still runs fixture teardown after a
 * test times out, while a `finally` in a hung test body never runs, so Host daemon and core processes registered here cannot leak.
 */
export const test = base.extend<{ defer: (step: () => unknown) => void }>({
  // oxlint-disable-next-line no-empty-pattern -- Playwright reads fixture dependencies from the destructuring pattern.
  defer: async ({}, use) => {
    const steps: (() => unknown)[] = [];
    await use((step) => {
      steps.push(step);
    });
    await cleanUp(...steps.toReversed());
  },
});

test.setTimeout(120_000);

/** URL pathname and search params (compared as key/value pairs regardless of encoding). */
export function placeOf(href: string) {
  const url = new URL(href);
  return { pathname: url.pathname, search: Object.fromEntries(url.searchParams) };
}

/** In-app target pointed to by `redirect` on the login URL. */
export function redirectOf(loginHref: string, origin: string) {
  const redirect = new URL(loginHref).searchParams.get("redirect");
  expect(redirect).toBeTruthy();
  return placeOf(new URL(redirect ?? "", origin).href);
}

export interface SentRequest {
  kind: "control" | "data" | "resize";
  grid?: { cols: number; rows: number };
}

/**
 * Row and column of the single input element (IME candidate anchor), computed from its offset relative to the canvas and cell size.
 * Cell size is canvas dimensions divided by core-reported cols x rows (pane header grid), without reading view internals.
 */
export async function caretCell(page: Page) {
  const label = await page.locator('[data-slot="pane-grid"]').first().getAttribute("aria-label");
  const [, cols, rows] = /^(\d+) columns, (\d+) rows$/.exec(label ?? "") ?? [];
  if (!cols || !rows) return undefined;
  return page.evaluate(
    ([cols, rows]) => {
      const input = document.activeElement;
      const canvas = input?.closest(".terminal-viewport")?.querySelector("canvas");
      if (!input || !canvas) return undefined;
      const box = canvas.getBoundingClientRect();
      const caret = input.getBoundingClientRect();
      return {
        col: Math.round((caret.left - box.left) / (box.width / cols)),
        row: Math.round((caret.top - box.top) / (box.height / rows)),
      };
    },
    [Number(cols), Number(rows)] as const,
  );
}

export async function paneBoxes(regions: Locator) {
  return regions.evaluateAll((nodes) =>
    nodes.map((node) => {
      const rect = node.getBoundingClientRect();
      return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
    }),
  );
}

/** Re-read after two frames; unchanged pane positions mean layout has settled. */
export async function layoutSettled(page: Page, regions: Locator) {
  const before = JSON.stringify(await paneBoxes(regions));
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
  return JSON.stringify(await paneBoxes(regions)) === before;
}

/** Open the pane's `...` menu and click an item. */
export async function paneMenu(pane: Locator, item: string) {
  await pane.getByRole("button", { name: "Pane menu" }).click();
  await pane.page().getByRole("menuitem", { name: item }).click();
}

/** Effective size checked in the pane's "Font size" menu. */
export async function paneFont(pane: Locator) {
  const page = pane.page();
  await pane.getByRole("button", { name: "Pane menu" }).click();
  await page.getByRole("menuitem", { name: "Font size" }).hover();
  // Checked radio item in the Font size submenu; ignore the "Terminal | Conversation" view radio in the main menu.
  const checked = page
    .getByRole("menu", { name: "Font size" })
    .locator('[role="menuitemradio"][aria-checked="true"]');
  const text = (await checked.textContent())?.trim() ?? "";
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  return text;
}

export async function setPaneFont(pane: Locator, size: string) {
  const page = pane.page();
  await pane.getByRole("button", { name: "Pane menu" }).click();
  await page.getByRole("menuitem", { name: "Font size" }).hover();
  await page.getByRole("menu", { name: "Font size" }).getByText(size, { exact: true }).click();
  await expect(page.getByRole("menu")).toHaveCount(0);
}

export const panes = (device: Page) => device.locator('[data-slot="pane-card"]:visible');
