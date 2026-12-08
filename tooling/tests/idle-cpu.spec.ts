import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { requireScreenText } from "./canvas-probes.ts";
import { cleanUp, layoutRpc, startCore } from "./core-fixture.ts";
import { startLinkedEnvironment, type LinkedEnvironment } from "./linked-environment.ts";
import { PERF_LANE_SKIP, perfLane } from "./perf-lane.ts";

// Idle cost of open local panes: with every terminal silent, sample animation-frame callbacks, page main-thread
// task time, and per-process CPU (CDP SystemInfo) over a fixed window. Numbers depend on the machine; perf lane only.
// Rerun:
//   SIGO_TEST_PERF=1 SIGO_TEST_HC="$(command -v hc)" pnpm exec playwright test \
//     --config tooling/tests/playwright.config.ts idle-cpu --project web

const hc = Boolean(process.env.SIGO_TEST_HC);
const SAMPLE_MS = Number(process.env.SIGO_TEST_IDLE_MS ?? 10_000);
const block = (id: string, terminal: string) => ({ id, type: "block", content: { terminal } });

test.describe("Idle CPU @perf", () => {
  test.skip(!hc, "Requires SIGO_TEST_HC for real terminals.");
  test.skip(!perfLane, PERF_LANE_SKIP);

  test("silent panes do not keep scheduling frames", async ({ browser }) => {
    test.setTimeout(180_000);
    const root = mkdtempSync("/tmp/sigo-idle-cpu-");
    const floods = Array.from({ length: 7 }, (_, index) => ({
      name: `i${index}`,
      history: 200,
      rate: 0,
    }));
    let linked: LinkedEnvironment | undefined;
    let core: Awaited<ReturnType<typeof startCore>> | undefined;
    try {
      core = await startCore(join(root, "core"), "echo-probe", undefined, { floods });
      const [a, b, c, ...background] = core.floodAddresses;
      const { version } = (await layoutRpc(core.socketPath, "doc.get")).result as {
        version: number;
      };
      await layoutRpc(core.socketPath, "doc.set", {
        version,
        value: {
          spaces: [
            {
              id: "idle",
              name: "Idle",
              folder: "",
              tabs: [
                {
                  id: "front",
                  name: "Front",
                  root: {
                    id: "front-root",
                    type: "row",
                    children: [
                      block("p0", "t7"),
                      block("p1", a!),
                      block("p2", b!),
                      block("p3", c!),
                    ],
                  },
                },
                {
                  id: "back",
                  name: "Back",
                  root: {
                    id: "back-root",
                    type: "row",
                    children: background.map((address, index) => block(`b${index}`, address)),
                  },
                },
              ],
            },
          ],
        },
      });
      linked = await startLinkedEnvironment({ browser, root, coreSocket: core.socketPath });
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const page = await context.newPage();
      await page.addInitScript(() => {
        const native = window.requestAnimationFrame.bind(window);
        Reflect.set(window, "__rafCalls", 0);
        window.requestAnimationFrame = (callback) =>
          native((time) => {
            Reflect.set(window, "__rafCalls", (Reflect.get(window, "__rafCalls") as number) + 1);
            callback(time);
          });
      });
      try {
        await page.goto(await linked.signInLocal(page));
        await requireScreenText(page);
        await expect(page.getByRole("region", { name: "Terminal screen" })).toHaveCount(4);
        // Let mount, first frames, and history settle.
        await page.waitForTimeout(3000);

        const cdp = await context.newCDPSession(page);
        await cdp.send("Performance.enable");
        const browserCdp = await browser.newBrowserCDPSession();
        const metrics = async () => {
          const { metrics: list } = await cdp.send("Performance.getMetrics");
          return Object.fromEntries(list.map(({ name, value }) => [name, value]));
        };
        const processes = async () => {
          try {
            const { processInfo } = await browserCdp.send("SystemInfo.getProcessInfo");
            return processInfo;
          } catch {
            return [];
          }
        };
        const raf = () => page.evaluate(() => Reflect.get(window, "__rafCalls") as number);

        const [m0, p0, r0] = [await metrics(), await processes(), await raf()];
        await page.waitForTimeout(SAMPLE_MS);
        const [m1, p1, r1] = [await metrics(), await processes(), await raf()];

        const seconds = SAMPLE_MS / 1000;
        const cpuByType: Record<string, number> = {};
        for (const after of p1) {
          const before = p0.find(({ id }) => id === after.id);
          if (!before) continue;
          cpuByType[after.type] = (cpuByType[after.type] ?? 0) + (after.cpuTime - before.cpuTime);
        }
        const report = {
          sampleSeconds: seconds,
          rafPerSecond: (r1 - r0) / seconds,
          pageTaskPercent: ((m1.TaskDuration! - m0.TaskDuration!) / seconds) * 100,
          pageScriptPercent: ((m1.ScriptDuration! - m0.ScriptDuration!) / seconds) * 100,
          cpuPercentByProcessType: Object.fromEntries(
            Object.entries(cpuByType).map(([type, cpu]) => [type, (cpu / seconds) * 100]),
          ),
        };
        console.info("IDLE_CPU", JSON.stringify(report));
        // Before event-driven follow, every mounted pane requested a frame each vsync (~60/s per pane, ~480/s here).
        expect(report.rafPerSecond).toBeLessThan(20);
      } finally {
        await context.close();
      }
    } finally {
      await cleanUp(
        () => linked?.dispose(),
        () => core?.stop(),
        () => rmSync(root, { recursive: true, force: true }),
      );
    }
  });
});
