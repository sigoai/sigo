import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { cpus, release } from "node:os";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import { percentileRank } from "../bench/desktop-nsh/lib/metrics-parse.ts";
import {
  readLoad1,
  startQuietSampler,
  waitForQuietMachine,
} from "../bench/desktop-nsh/lib/quiet-guard.ts";
import { cleanUp, startCore } from "./core-fixture.ts";
import { startLinkedEnvironment, type LinkedEnvironment } from "./linked-environment.ts";
import { LANES, requirePerfLane } from "./perf-lane.ts";
import { enterSpace, observing, openComputerPage, panes, terminal } from "./web-space-page.ts";
import { space, splitSpace, writeSpaces } from "./web-spaces.ts";
import { screen } from "./web-terminal-page.ts";

// Local typing latency of the Web terminal (ADR-0098): the time from a key to the channel, plus the
// time from the echo's arrival to its frame. The Relay round trip between them is reported apart.

test.skip(!process.env.SIGO_TEST_HC, "Needs a real isolated herdr-core: set SIGO_TEST_HC.");
// Recording a trace adds work to every key.
test.use({ trace: "off" });

const BUDGET_P95_MS = 16;
const WARM_UP = 20;
const ALPHABET = "abcdefghij";

interface Sample {
  readonly total: number;
  readonly hops: { readonly input: number; readonly "round-trip": number; readonly paint: number };
}

const ECHO = `
import os, sys, tty
tty.setraw(0)
os.write(1, b"ECHO ")
while True:
    data = os.read(0, 65536)
    if not data: break
    with open(sys.argv[1], "ab") as out: out.write(data)
    os.write(1, data)
`;
/** About 1.6 MB/s in each pane. */
const FLOOD = `
import os, time
line = 0
while True:
    os.write(1, "".join(f"flood {line + n:08d} " + "x" * 60 + "\\r\\n" for n in range(200)).encode())
    line += 200
    time.sleep(0.01)
`;

type RunChild = NonNullable<Awaited<ReturnType<typeof startCore>>["runChild"]>;

function startEcho(runChild: RunChild, log: string) {
  return {
    address: runChild(null, "echo", ["python3", "-c", ECHO, log]),
    received: () => (existsSync(log) ? readFileSync(log, "utf8") : ""),
  };
}

const samplesOf = (page: Page) =>
  page.evaluate(
    () =>
      (Reflect.get(window, "sigoDevHud") as { latency(): { samples: Sample[] } }).latency().samples,
  );
const resetSamples = (page: Page) =>
  page.evaluate(() => (Reflect.get(window, "sigoDevHud") as { reset(): void }).reset());

/** One key at a time, each after the last one is on screen, at uneven times so as not to follow the frames. */
async function type(page: Page, count: number): Promise<string> {
  let typed = "";
  for (let index = 0; index < count; index += 1) {
    const key = ALPHABET[index % ALPHABET.length]!;
    await page.keyboard.press(key);
    typed += key;
    await expect
      .poll(async () => (await samplesOf(page)).length, { intervals: [10] })
      .toBe(index + 1);
    await page.waitForTimeout(20 + ((index * 7) % 17));
  }
  return typed;
}

const distribution = (values: readonly number[]) => ({
  p50: percentileRank(values, 0.5),
  p95: percentileRank(values, 0.95),
  p99: percentileRank(values, 0.99),
  max: Math.max(...values),
});

for (const { perf, tag } of LANES)
  for (const printing of [0, 3])
    test(`every key is drawn while ${printing} other panes print${tag}`, async ({ browser }) => {
      requirePerfLane(perf);
      const keys = perf ? 200 : 20;
      const runs = perf ? 3 : 1;
      // Waiting for a quiet machine can take 20 minutes.
      test.setTimeout(perf ? 30 * 60_000 : 90_000);
      const root = mkdtempSync("/tmp/hb-web-latency-");
      let core: Awaited<ReturnType<typeof startCore>> | undefined;
      let linked: LinkedEnvironment | undefined;
      let page: Page | undefined;
      try {
        core = await startCore(join(root, "core"), "web-latency-probe");
        linked = await startLinkedEnvironment({ browser, root, coreSocket: core.socketPath });
        const { runChild } = core;
        if (!runChild) throw new Error("The real core starts terminals.");
        const echo = startEcho(runChild, join(root, "typed"));
        const floods = Array.from({ length: printing }, (_, index) =>
          runChild(null, `flood-${index}`, ["python3", "-c", FLOOD]),
        );
        await writeSpaces(core.socketPath, [
          printing ? splitSpace("work", echo.address, ...floods) : space("work", echo.address),
        ]);
        page = await openComputerPage(browser, linked);
        await page.evaluate(() => localStorage.setItem("sigo:dev-hud", "1"));
        await page.reload();
        // The open panel draws every 250 ms.
        await page.getByRole("button", { name: "Collapse" }).click();
        await enterSpace(page, "work");
        await expect(panes(page)).toHaveCount(printing + 1);
        const box = panes(page).first();
        await expect(observing(box)).toBeVisible({ timeout: 20_000 });
        await terminal(box).click();
        await expect(observing(box)).toHaveCount(0);
        await expect.poll(() => screen(box)).toContain("ECHO");

        let sent = "";
        const results = [];
        for (let run = 1; run <= runs; run += 1) {
          const loadBefore = perf ? await waitForQuietMachine() : readLoad1();
          sent += await type(page, WARM_UP);
          await resetSamples(page);
          const sampler = startQuietSampler({
            // The browser, the core and the programs are children of this worker.
            roles: { appPids: [process.pid] },
            ruleMode: "strict",
            initialLoadBefore: loadBefore,
          });
          sent += await type(page, keys);
          const quiet = await sampler.stop();
          const samples = await samplesOf(page);
          await resetSamples(page);
          expect(samples).toHaveLength(keys);
          results.push({
            run,
            quiet,
            local: distribution(samples.map(({ hops }) => hops.input + hops.paint)),
            roundTrip: distribution(samples.map(({ hops }) => hops["round-trip"])),
            total: distribution(samples.map(({ total }) => total)),
            samples,
          });
        }
        // Functional, in both variants: the program got every key once and in order.
        await expect.poll(echo.received).toBe(sent);

        const evidence = {
          scenario: { printing, keys, warmUp: WARM_UP },
          budgetP95Ms: BUDGET_P95_MS,
          machine: { cpu: cpus()[0]?.model, cores: cpus().length, os: release() },
          browser: browser.version(),
          valid: perf && results.every(({ quiet }) => quiet.valid),
          results,
        };
        const directory = process.env.SIGO_EVIDENCE_DIR ?? test.info().outputDir;
        mkdirSync(directory, { recursive: true });
        writeFileSync(
          join(directory, `web-typing-${printing}-${perf ? "perf" : "functional"}.json`),
          JSON.stringify(evidence, null, 2),
        );
        if (!perf) return;
        // An invalid run says nothing about the budget, so it must not look like a pass.
        expect(
          results.flatMap(({ run, quiet }) =>
            quiet.violations.map((text) => `run ${run}: ${text}`),
          ),
          "the machine was too busy: this measurement is invalid",
        ).toEqual([]);
        // The budget is for typing alone; beside printing panes the numbers are only reported.
        if (printing === 0)
          for (const { run, local } of results)
            expect(local.p95, `run ${run}, local p95`).toBeLessThanOrEqual(BUDGET_P95_MS);
      } finally {
        await cleanUp(
          () => page?.context().close(),
          () => linked?.dispose(),
          () => core?.stop(),
        );
        rmSync(root, { recursive: true, force: true });
      }
    });
