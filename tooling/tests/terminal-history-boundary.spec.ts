import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { captureScreen, cleanUp, evidenceDir, startCore } from "./core-fixture.ts";
import { startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";

// SIGO-301 (ADR-0028 "Local history"): herdr-core retains only ~2630 lines; local VT already replays more on mount,
// so there is no earlier output to backfill. Scrolling to the top of local history shows an honest boundary notice
// in two variants: when local history has not been trimmed (line count below the 10000 cap), the top is the earliest
// line core provided at mount ("Earliest available output"); once output floods past the cap and the oldest lines are
// evicted by the engine, it shows "Earlier output exceeded retention limit".
// Real isolated core: the flood terminal first writes 12000 numbered history lines, then continues at `rate` bytes/s.

const hc = process.env.SIGO_TEST_HC;
const FLOOD = "long-history";

const CASES = [
  // ~20 lines/s: local history stays at the line count replayed on mount without trimming.
  { name: "本地历史未被裁", rate: 1600, kind: "earliest", text: "Earliest available output" },
  // ~7500 lines/s: hits the 10000-line cap within seconds and trims the oldest lines.
  {
    name: "本地历史已被裁",
    rate: 600_000,
    kind: "trimmed",
    text: "Earlier output exceeded retention limit",
  },
] as const;

for (const { name, rate, kind, text } of CASES) {
  test(`本地 VT 滚到历史顶端显示边界提示（${name}），离开顶端收起，不发补拉请求`, async ({
    page,
  }) => {
    test.skip(!hc, "需要 SIGO_TEST_HC：历史顶端要真实 core 的历史");
    test.setTimeout(120_000);
    const root = mkdtempSync("/tmp/sigo-boundary-");
    let core: Awaited<ReturnType<typeof startCore>> | undefined;
    let local: LocalEnvironment | undefined;
    try {
      core = await startCore(join(root, "core"), "boundary-probe", undefined, {
        floods: [{ name: FLOOD, history: 12_000, rate }],
      });
      const fixture = core;
      await expect
        .poll(() => fixture.floodBytes(FLOOD), { timeout: 30_000 })
        .toBeGreaterThan(12_000 * 80);
      local = await startLocalEnvironment({ root, coreSocket: core.socketPath });
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.emulateMedia({ colorScheme: "light" });
      await page.addInitScript({
        path: createRequire(import.meta.url).resolve("axe-core/axe.min.js"),
      });
      const screen = await captureScreen(page);
      await local.signIn(page);
      const requests: string[] = [];
      page.on("request", (request) => requests.push(new URL(request.url()).pathname));
      await page.goto(local.href);
      await page.getByRole("link", { name: FLOOD, exact: true }).click();
      const output = page.getByRole("region", { name: "Terminal screen" });
      await expect(output.locator("canvas")).toBeVisible();
      await expect.poll(screen, { timeout: 15_000 }).toMatch(/flood \d{8}/);
      const boundary = page.getByRole("status").filter({ hasText: text });
      await expect(boundary).toHaveCount(0);

      await output.hover();
      await expect
        .poll(async () => {
          await page.mouse.wheel(0, -200_000);
          return output.evaluate((element) => element.scrollTop);
        })
        .toBeLessThan(1);
      await page.mouse.wheel(0, -400);
      await expect(boundary).toBeVisible();
      await expect(boundary).toHaveText(text);
      await expect(boundary).toHaveAttribute("data-terminal-history-boundary", kind);
      await page.screenshot({ path: join(evidenceDir("SIGO-301"), `boundary-${kind}.light.png`) });
      const violations = await boundary.evaluate(async (element) => {
        const { axe } = window as typeof window & {
          axe: { run(context: Element, options: unknown): Promise<{ violations: unknown[] }> };
        };
        return (await axe.run(element, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa"] } }))
          .violations;
      });
      expect(violations).toEqual([]);

      await output.hover();
      await expect
        .poll(async () => {
          // Scroll down by the same magnitude used to reach the top so trimmed-history floods
          // (~7500 lines/s) cannot evict past a small wheel step and pin scrollTop back at 0.
          await page.mouse.wheel(0, 200_000);
          return boundary.count();
        })
        .toBe(0);
      expect(requests.filter((path) => path.includes("history"))).toEqual([]);
    } finally {
      await cleanUp(
        () => local?.dispose(),
        () => core?.stop(),
        () => rmSync(root, { recursive: true, force: true }),
      );
    }
  });
}
