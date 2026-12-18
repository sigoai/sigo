import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";
import { z } from "zod";

import { coreRpc, layoutRpc, startCore } from "./core-fixture.ts";
import {
  localPresizes,
  startLocalEnvironment,
  type LocalEnvironment,
} from "./local-environment.ts";

// SIGO-530 (ADR-0049 decision 1): with 10 Spaces, 40 Tabs, and 84 live terminals on the local core, every terminal stays mounted in
// the WorkbenchTerminalRuntime while the document holds only the shown Tab's cards. The page DOM stays bounded (about 2,000 nodes)
// and does not grow with background Tabs; switching Tabs swaps the cards without leaving any behind.

test.setTimeout(300_000);

const hc = process.env.SIGO_TEST_HC;
const SPACES = 10;
const TABS = 4;
/** Tab t of Space s holds 3 panes for the first 4 Tabs overall, 2 otherwise: 4 * 3 + 36 * 2 = 84 terminals. */
const panesOf = (s: number, t: number) => (s * TABS + t < 4 ? 3 : 2);
const DOM_BUDGET = 2000;

interface RuntimeHook {
  mounted(): string[];
  tabScreenText(tab: string): Promise<string | undefined>;
}

const domNodes = (page: Page) => page.evaluate(() => document.getElementsByTagName("*").length);
const mounted = (page: Page) =>
  page.evaluate(() => (Reflect.get(window, "sigoTerminalRuntime") as RuntimeHook).mounted().length);

test("10 Spaces / 40 Tabs / 84 terminals: all stay mounted in the runtime while the DOM holds only the shown Tab", async ({
  page,
}) => {
  test.skip(!hc, "需要 SIGO_TEST_HC：百级真实终端");
  test.setTimeout(180_000);
  const root = mkdtempSync("/tmp/sk-dom-budget-");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let local: LocalEnvironment | undefined;
  try {
    core = await startCore(join(root, "core"), "budget-probe");
    const socket = core.socketPath;
    const addresses: string[] = [];
    const total = Array.from({ length: SPACES }, (_, s) =>
      Array.from({ length: TABS }, (_, t) => panesOf(s, t)),
    )
      .flat()
      .reduce((sum, count) => sum + count, 0);
    for (let index = 0; index < total; index += 1) {
      const run = await coreRpc(socket, "terminal.run", {
        argv: ["sh", "-c", `printf 'PANE-${index}\\n'; exec sleep 3600`],
        cwd: root,
        no_parent: true,
        no_notify: true,
      });
      addresses.push(z.object({ address: z.string() }).parse(run.result).address);
    }
    let next = 0;
    const spaces = Array.from({ length: SPACES }, (_, s) => ({
      id: `sp-${s}`,
      name: `Space ${s}`,
      folder: "",
      tabs: Array.from({ length: TABS }, (_, t) => ({
        id: `tb-${s}-${t}`,
        name: `Tab ${s}.${t}`,
        root: {
          id: `row-${s}-${t}`,
          type: "row",
          children: Array.from({ length: panesOf(s, t) }, (_, p) => ({
            id: `p-${s}-${t}-${p}`,
            type: "block",
            content: { terminal: addresses[next++] },
          })),
        },
      })),
    }));
    expect((await layoutRpc(socket, "doc.set", { version: 0, value: { spaces } })).result).toEqual({
      version: 1,
    });

    local = await startLocalEnvironment({ root, coreSocket: socket });
    await page.setViewportSize({ width: 1400, height: 900 });
    await local.signIn(page);
    await page.goto(local.href);
    await page
      .locator('[data-slot="sidebar-spaces"] [data-slot="space-row"]')
      .filter({ hasText: "Space 0" })
      .click();
    await expect(page.locator(".workbench-stage")).toHaveAttribute("data-canvas-stage", "");

    // Every live terminal of every Tab is mounted by the runtime, including the 39 Tabs that were never shown.
    await expect.poll(() => mounted(page), { timeout: 120_000 }).toBe(total);
    await expect
      .poll(
        () =>
          page.evaluate(async () =>
            (Reflect.get(window, "sigoTerminalRuntime") as RuntimeHook).tabScreenText("tb-9-3"),
          ),
        { timeout: 120_000 },
      )
      .toContain("PANE-");

    // Only the shown Tab has cards: no hidden Tab trees, cards, or placeholder canvases.
    await expect(page.locator(".workbench-tree")).toHaveCount(1);
    await expect(page.locator('[data-slot="pane-card"]')).toHaveCount(3);
    await expect(page.locator("canvas[data-surface-pane]")).toHaveCount(3);
    const first = await domNodes(page);
    expect(first).toBeLessThan(DOM_BUDGET);

    // Background Presize: every terminal outside the shown Tab is sized to its laid-out grid without any DOM, so switching to it
    // needs no redraw wait.
    await expect
      .poll(
        () =>
          localPresizes(page).then(
            (presizes) => new Set(presizes.map(({ address }) => address)).size,
          ),
        {
          timeout: 90_000,
        },
      )
      .toBeGreaterThanOrEqual(total - 3);
    // Visit another Space and a 2-pane Tab: the outgoing cards leave, the DOM stays within budget.
    await page
      .locator('[data-slot="sidebar-spaces"] [data-slot="space-row"]')
      .filter({ hasText: "Space 7" })
      .click();
    const tabs = page.getByRole("region", { name: "Tab bar" });
    // Keyboard focus lands in the target Tab's pane on the click's own frame (same-frame commit, ADR-0049).
    await page.evaluate(() => {
      addEventListener(
        "click",
        () =>
          requestAnimationFrame(() =>
            Reflect.set(
              window,
              "__focusOnNextFrame",
              document.activeElement
                ?.closest(".terminal-viewport")
                ?.getAttribute("data-scene-address") ?? null,
            ),
          ),
        { once: true, capture: true },
      );
    });
    await tabs.getByRole("tab", { name: "Tab 7.2" }).click();
    await expect(tabs.getByRole("tab", { name: "Tab 7.2" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(page.locator('[data-slot="pane-card"]')).toHaveCount(2);
    await expect(page.locator(".workbench-tree")).toHaveCount(1);
    await expect
      .poll(() => page.evaluate(() => Reflect.get(window, "__focusOnNextFrame") !== undefined))
      .toBe(true);
    const focusedOnNextFrame = await page.evaluate(
      () => Reflect.get(window, "__focusOnNextFrame") as unknown,
    );
    expect(
      await page
        .locator('[data-slot="pane-card"] .terminal-viewport')
        .evaluateAll((viewports) =>
          viewports.map((viewport) => viewport.getAttribute("data-scene-address")),
        ),
    ).toContain(focusedOnNextFrame);
    const later = await domNodes(page);
    expect(later).toBeLessThan(DOM_BUDGET);
    expect(await mounted(page)).toBe(total);
  } finally {
    await local?.dispose().catch(() => undefined);
    await core?.stop().catch(() => undefined);
    rmSync(root, { recursive: true, force: true });
  }
});
