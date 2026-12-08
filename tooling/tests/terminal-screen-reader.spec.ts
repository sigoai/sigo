import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";
import { z } from "zod";

import { captureScreen, seedSinglePaneSpace, startCore } from "./core-fixture.ts";
import { startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";
import { calibratedExitKey } from "./terminal-keyboard-fixture.ts";

// Terminal screen reader (SIGO-188): visuals are rendered on a canvas, so screen readers rely on a visually hidden
// "Terminal output" list and an aria-live announcement region inside the view. Runs against the local workbench
// (isolated core + probe) to verify: visible lines enter the accessibility tree, new output enters the live region,
// keyboard navigation (Enter to enter input, Shift+Esc back to output) is preserved, and the terminal region has zero
// axe violations. Actual VoiceOver speech cannot be automated; manual test steps are in the ticket evidence.

test.setTimeout(120_000);
// The local page's CSP blocks inline scripts; axe is injected only in tests.
test.use({ bypassCSP: true });

const axeSource = readFileSync(
  createRequire(import.meta.url).resolve("axe-core/axe.min.js"),
  "utf8",
);
const AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const axeViolationsSchema = z.array(
  z.object({ id: z.string(), help: z.string(), nodes: z.array(z.object({ html: z.string() })) }),
);

/** Run axe only on the terminal region (the rest of the page is guarded by Gallery). */
async function terminalViolations(page: Page) {
  await page.addScriptTag({ content: axeSource });
  const violations = await page.evaluate(async (tags) => {
    const { axe } = window as unknown as {
      axe: { run: (context: unknown, options: unknown) => Promise<{ violations: unknown[] }> };
    };
    const result = await axe.run(
      { include: [".terminal-viewport"] },
      { runOnly: { type: "tag", values: tags } },
    );
    return result.violations;
  }, AXE_TAGS);
  return axeViolationsSchema
    .parse(violations)
    .map(({ id, help, nodes }) => `${id}: ${help} — ${nodes.map((node) => node.html).join(" | ")}`);
}

test("终端读屏：可见行进可访问树，新输出进播报区，键盘导航不变，axe 零违规", async ({ page }) => {
  const root = mkdtempSync("/tmp/hb-sr-");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let local: LocalEnvironment | undefined;
  try {
    core = await startCore(join(root, "core"), "reader-probe");
    await seedSinglePaneSpace(core.socketPath);
    local = await startLocalEnvironment({ root, coreSocket: core.socketPath });
    const screen = await captureScreen(page);
    await local.signIn(page);
    await page.goto(local.href);
    await page.getByRole("link", { name: "reader-probe" }).click();
    await expect.poll(screen).toContain("KEYS[]");

    const output = page.getByRole("region", { name: "Terminal screen" });
    const lines = output.getByRole("list", { name: "Terminal output" });
    await expect(lines.getByRole("listitem").filter({ hasText: "KEYS[]" })).toHaveCount(1);
    expect(await terminalViolations(page)).toEqual([]);

    // Keyboard navigation: Enter on viewport enters input; typed character echoes from probe as new output into the live region.
    await output.focus();
    await output.press("Enter");
    await expect(output).not.toBeFocused();
    await page.keyboard.type("a");
    await expect.poll(screen).toContain("KEYS[61]");
    await expect(lines.getByRole("listitem").filter({ hasText: "KEYS[61]" })).toHaveCount(1);
    await expect(output.locator('[aria-live="polite"]')).toContainText("KEYS[61]");
    const probe = core.probe;
    const beforeExit = await probe();

    // Use the locally calibrated exit combo to return to output navigation; the screen-reader layer adds no extra Tab stops.
    await page.keyboard.press(calibratedExitKey);
    await expect(output).toBeFocused();
    await expect(lines.locator("[tabindex]")).toHaveCount(0);
    expect(await terminalViolations(page)).toEqual([]);

    // Return to the same terminal and type again; probe must receive only one more plain character.
    await output.press("Enter");
    await page.keyboard.type("b");
    await expect.poll(async () => (await probe()).keys).toBe("6162");
    const afterReturn = await probe();
    expect(afterReturn.pid).toBe(beforeExit.pid);
    await test.info().attach("退出前与返回后的探针读数", {
      body: JSON.stringify({ beforeExit, afterReturn }, null, 2),
      contentType: "application/json",
    });
  } finally {
    await local?.dispose();
    try {
      await core?.stop();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});
