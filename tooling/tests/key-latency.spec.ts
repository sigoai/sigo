import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Locator, type Page } from "@playwright/test";

import { requireScreenText } from "./canvas-probes.ts";
import { cleanUp, layoutRpc, startCore } from "./core-fixture.ts";
import { launchDesktop } from "./desktop-fixture.ts";
import { startLinkedEnvironment, type LinkedEnvironment } from "./linked-environment.ts";
import { PERF_LANE_SKIP, perfLane } from "./perf-lane.ts";

// SIGO-176: when the Dev HUD is open, the Local workbench records four hops from five timestamps: key -> send -> core write -> output -> submit.
// Types 200 keys on an isolated real core + echo probe, reads per-hop distributions from `window.sigoDevHud`, and uses the renderer text hook
// to independently time when the submitted frame first contains the expected KEYS text.
// Numbers depend on machine load and only run when SIGO_TEST_PERF=1.
// Rerun:
//   SIGO_TEST_PERF=1 SIGO_TEST_HC="$(command -v hc)" pnpm exec playwright test \
//     --config tooling/tests/playwright.config.ts key-latency --project web
//   WebKit: add SIGO_TEST_BROWSER_NAME=webkit; Electron: add SIGO_TEST_DESKTOP=1 --project desktop.
// Reports are written as JSON under SIGO_EVIDENCE_DIR (default test root).

const hc = Boolean(process.env.SIGO_TEST_HC);
const KEYS = Number(process.env.SIGO_TEST_KEYS ?? 200);
/** Match full KEYS text in the top three rows for the first 100 inputs, as in the original cross-check. */
const INDEPENDENT_KEYS = 100;

const evidence = (root: string, name: string, body: unknown) => {
  const directory = process.env.SIGO_EVIDENCE_DIR ?? root;
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, name), JSON.stringify(body, null, 2));
  console.info(name, JSON.stringify(body));
};

interface Sample {
  path: "local" | "relay";
  hops: Record<string, number>;
  total: number;
}

interface DevHudReport {
  summary: { count: number; maxSumError: number; hops: Record<string, unknown>; total: unknown };
  samples: Sample[];
}

const block = (id: string, terminal: string) => ({ id, type: "block", content: { terminal } });

/**
 * One foreground Tab holds the probe; flooding terminals (if any) are grouped four per background Tab.
 * Local background terminals stay mounted (ADR-0028). Only the front flood also shares the probe's canvas.
 */
async function writeLayout(socketPath: string, floods: readonly string[], front = false) {
  const beside = front ? floods[0] : undefined;
  const background = front ? floods.slice(1) : floods;
  const floodTabs = Array.from({ length: Math.ceil(background.length / 4) }, (_, tab) => ({
    id: `flood-${tab}`,
    name: `Flood ${tab + 1}`,
    root: {
      id: `flood-${tab}-root`,
      type: "row",
      children: background
        .slice(tab * 4, tab * 4 + 4)
        .map((address, index) => block(`flood-${tab}-${index}`, address)),
    },
  }));
  const { version } = (await layoutRpc(socketPath, "doc.get")).result as { version: number };
  await layoutRpc(socketPath, "doc.set", {
    version,
    value: {
      spaces: [
        {
          id: "latency",
          name: "Latency",
          folder: "",
          tabs: [
            {
              id: "front",
              name: "Foreground",
              root: beside
                ? {
                    id: "front-root",
                    // Stacked vertically: probe keeps full width for the independent timer.
                    type: "column",
                    children: [block("front-pane", "t7"), block("front-flood", beside)],
                  }
                : block("front-pane", "t7"),
            },
            ...floodTabs,
          ],
        },
      ],
    },
  });
}

/** Enables the Dev HUD switch (read once on page load). */
const enableHud = (page: Page) =>
  page.addInitScript(() => localStorage.setItem("sigo:dev-hud", "1"));

interface ScreenHooks {
  screenText(element: Element): Promise<string | undefined>;
  ownsInput(element: Element): boolean | undefined;
  observeText(element: Element, observer: (text: string) => void): (() => void) | undefined;
}

/** Arm a separate DOM keydown clock and inspect the text of actual submitted frames. */
async function armEcho(canvas: Locator, expected: string) {
  await canvas.evaluate((element, text) => {
    const host = Reflect.get(window, "sigoTerminalScreen") as ScreenHooks;
    const listen = new AbortController();
    let start: number | undefined;
    document.addEventListener(
      "keydown",
      (event) => {
        start = event.timeStamp;
      },
      {
        capture: true,
        once: true,
        signal: listen.signal,
      },
    );
    const done = new Promise<number>((resolve, reject) => {
      const stop = host.observeText(element, (drawn) => {
        if (start === undefined || !drawn.split("\n").slice(0, 3).join("").includes(text)) return;
        const elapsed = performance.now() - start;
        finish();
        resolve(elapsed);
      });
      if (!stop) {
        listen.abort();
        throw new Error("Terminal renderer is not attached.");
      }
      const timeout = setTimeout(() => {
        finish();
        reject(new Error(`Expected echo was not submitted: ${text}`));
      }, 5000);
      function finish() {
        clearTimeout(timeout);
        listen.abort();
        stop?.();
      }
    });
    Reflect.set(window, "__echo", done);
  }, expected);
}

async function typeAndTrace(
  page: Page,
  count: number,
  probeKeys: () => Promise<string>,
  shot: string,
  foregroundPanes = 1,
) {
  await requireScreenText(page);
  const panes = page.getByRole("region", { name: "Terminal screen" });
  await expect(panes).toHaveCount(foregroundPanes);
  const front = panes.and(page.locator('[data-scene-address="t7"]'));
  const canvas = front.locator("canvas");
  const draw = (pane: Locator) =>
    pane.evaluate((element) =>
      (Reflect.get(window, "sigoTerminalScreen") as ScreenHooks).screenText(element),
    );
  let keys = await probeKeys();
  expect(keys).toBe("");
  await expect.poll(() => draw(canvas)).toContain("KEYS[]");
  if (foregroundPanes === 2) {
    const flood = panes.last().locator("canvas");
    await expect.poll(() => draw(flood)).toContain("flood ");
    const firstDraw = await draw(flood);
    await expect.poll(() => draw(flood)).not.toBe(firstDraw);
  }
  await front.click();
  await expect(front.getByRole("textbox", { name: "Terminal input" })).toBeFocused();
  await expect(page.getByRole("complementary", { name: "Dev HUD" })).toBeVisible();
  // Takeover latency has its own tests. Start sampling only once the probe owns input.
  await expect
    .poll(() =>
      canvas.evaluate((element) =>
        (Reflect.get(window, "sigoTerminalScreen") as ScreenHooks).ownsInput(element),
      ),
    )
    .toBe(true);
  await page.evaluate(() => (Reflect.get(window, "sigoDevHud") as { reset: () => void }).reset());
  const independent: number[] = [];
  for (let index = 0; index < count; index += 1) {
    const char = String.fromCharCode(97 + (index % 26));
    keys += char.charCodeAt(0).toString(16);
    const timed = index < INDEPENDENT_KEYS;
    if (timed) await armEcho(canvas, `KEYS[${keys}]`);
    await page.keyboard.press(char);
    if (timed)
      independent.push(await page.evaluate(() => Reflect.get(window, "__echo") as Promise<number>));
    // Wait for the tracker to finish recording this key (core receipt may arrive after paint).
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (Reflect.get(window, "sigoDevHud") as { latency: () => DevHudReport }).latency().summary
              .count,
        ),
      )
      .toBe(index + 1);
  }
  await expect.poll(probeKeys).toBe(keys);
  const report = await page.evaluate(() => {
    const hud = Reflect.get(window, "sigoDevHud") as {
      latency: () => DevHudReport;
      longFrames: () => unknown;
    };
    return { ...hud.latency(), longFrames: hud.longFrames() };
  });
  // Capture HUD screenshot as evidence (as seen by developers).
  if (process.env.SIGO_EVIDENCE_DIR)
    await page
      .getByRole("complementary", { name: "Dev HUD" })
      .screenshot({ path: join(process.env.SIGO_EVIDENCE_DIR, `dev-hud-${shot}.png`) });
  /** Independent timing minus tracker total latency: positive means the independent check matched the submitted text later. */
  const signed = independent.map(
    (value, index) => value - (report.samples[index]?.total ?? Number.NaN),
  );
  const diffs = signed.map(Math.abs);
  return {
    keys: count,
    verifiedPtyBytes: keys.length / 2,
    summary: report.summary,
    longFrames: report.longFrames,
    paths: [...new Set(report.samples.map(({ path }) => path))],
    /** First INDEPENDENT_KEYS keypresses: independent timing (submitted pane text) and per-key difference vs tracker total latency. */
    independent: {
      keys: independent.length,
      p50: quantile(independent, 0.5),
      p95: quantile(independent, 0.95),
      p99: quantile(independent, 0.99),
      maxDiffFromTrace: Math.max(...diffs),
      p95DiffFromTrace: quantile(diffs, 0.95),
      minSignedDiff: Math.min(...signed),
      p50SignedDiff: quantile(signed, 0.5),
    },
  };
}

function quantile(values: number[], q: number) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * q) - 1))]!;
}

/**
 * Preserve the original cross-check: strict for idle and background flood, one-sided for foreground flood.
 * The independent read checks the expected text, while the HUD follows the first output through parser publication and submission.
 */
function check(
  report: Awaited<ReturnType<typeof typeAndTrace>>,
  crossCheck: "strict" | "lower-bound" = "strict",
) {
  expect(report.summary.count).toBe(report.keys);
  expect(report.independent.keys).toBe(Math.min(INDEPENDENT_KEYS, report.keys));
  expect(report.paths).toEqual(["local"]);
  // Acceptance: sum of hops matches end-to-end total latency within <= 1ms.
  expect(report.summary.maxSumError).toBeLessThanOrEqual(1);
  expect(Object.keys(report.summary.hops).sort()).toEqual(["core", "input", "paint", "uplink"]);
  // The independent content match must not precede the tracked submission by more than 1 ms.
  expect(report.independent.minSignedDiff).toBeGreaterThanOrEqual(-1);
  if (crossCheck === "strict")
    expect.soft(report.independent.p95DiffFromTrace).toBeLessThanOrEqual(2);
}

test.describe("Key latency trace @key-latency @perf", () => {
  test.skip(!hc, "Requires SIGO_TEST_HC for a real PTY echo round trip.");
  test.skip(!perfLane, PERF_LANE_SKIP);

  const LOADS = {
    idle: "Idle",
    flood: "Background flood",
    "front-flood": "Foreground flood",
  } as const;
  for (const load of ["idle", "flood", "front-flood"] as const) {
    test(`${LOADS[load]} - ${KEYS} keys with hop distributions and long frames`, async ({
      browser,
      browserName,
    }) => {
      test.setTimeout(240_000);
      const root = mkdtempSync(`/tmp/sigo-key-latency-${load}-`);
      const floods =
        load !== "idle"
          ? Array.from({ length: 8 }, (_, index) => ({
              name: `f${index}`,
              history: 2000,
              rate: Number(process.env.SIGO_TEST_FLOOD_RATE ?? 32 * 1024),
            }))
          : [];
      let linked: LinkedEnvironment | undefined;
      let core: Awaited<ReturnType<typeof startCore>> | undefined;
      try {
        core = await startCore(join(root, "core"), "echo-probe", undefined, { floods });
        await writeLayout(core.socketPath, core.floodAddresses, load === "front-flood");
        linked = await startLinkedEnvironment({ browser, root, coreSocket: core.socketPath });
        const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
        const page = await context.newPage();
        try {
          await enableHud(page);
          await page.goto(await linked.signInLocal(page));
          const startBytes = floods.map(({ name }) => core!.floodBytes(name));
          const report = await typeAndTrace(
            page,
            KEYS,
            async () => (await core!.probe()).keys,
            `${load}-${browserName}`,
            load === "front-flood" ? 2 : 1,
          );
          const bytesDuringRun = floods.map(
            ({ name }, index) => core!.floodBytes(name) - startBytes[index]!,
          );
          for (const bytes of bytesDuringRun) expect(bytes).toBeGreaterThan(0);
          evidence(root, `key-latency-${load}-${browserName}.json`, {
            browser: browserName,
            load:
              load === "idle"
                ? {}
                : {
                    floods: floods.length,
                    front: load === "front-flood" ? 1 : 0,
                    bytesPerSecond: floods[0]!.rate,
                    bytesDuringRun,
                  },
            ...report,
          });
          check(report, load === "front-flood" ? "lower-bound" : "strict");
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
  }

  test(`Electron - ${KEYS} keys with hop distributions @desktop`, async () => {
    test.skip(process.env.SIGO_TEST_DESKTOP !== "1", "Requires a graphical session.");
    test.setTimeout(240_000);
    const root = mkdtempSync("/tmp/sigo-key-latency-desk-");
    mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
    let app: Awaited<ReturnType<typeof launchDesktop>> | undefined;
    let core: Awaited<ReturnType<typeof startCore>> | undefined;
    try {
      core = await startCore(
        join(root, "core"),
        "echo-probe",
        join(root, "herdr-core", "default.sock"),
      );
      await writeLayout(core.socketPath, []);
      app = await launchDesktop(root);
      const page = await app.firstWindow({ timeout: 10_000 });
      await page.setViewportSize({ width: 1440, height: 900 }).catch(() => undefined);
      await enableHud(page);
      await page.reload();
      const report = await typeAndTrace(
        page,
        KEYS,
        async () => (await core!.probe()).keys,
        "idle-electron",
      );
      evidence(root, "key-latency-idle-electron.json", { browser: "electron", ...report });
      check(report);
    } finally {
      await cleanUp(
        () => app?.close(),
        () => core?.stop(),
        () => rmSync(root, { recursive: true, force: true }),
      );
    }
  });
});
