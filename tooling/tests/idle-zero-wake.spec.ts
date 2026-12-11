import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";
import { z } from "zod";

import { cleanUp, coreRpc, layoutRpc, startCore } from "./core-fixture.ts";
import {
  localPresizes,
  startLocalEnvironment,
  type LocalEnvironment,
} from "./local-environment.ts";
import { PERF_LANE_SKIP, perfLane } from "./perf-lane.ts";

// SIGO-531 (ADR-0049 decisions 6 and 7): zero-wake regression gates for the perf lane, on a real isolated core.
// 1. Visible quiet page with Inbox closed: a foreground Tab holding an `In progress` agent shows its braille spinner after each of 3 state
//    transitions. With no terminal output, only the shared 3 FPS spinner clock changes the page: no CSS animation runs, the page schedules
//    (almost) no animation frames, and the canvas submits no GPU work. Catches an infinite CSS animation, a rAF loop, or a spinner that
//    repaints the terminal canvas.
// 2. Hidden-Tab flood: terminals in a hidden Tab stream colored CJK/ASCII text and rotate their OSC 0 titles at 10 Hz while the visible
//    Tab stays silent. The single foreground canvas submits no GPU work and no hidden terminal refreshes its view. Catches background
//    panes that keep a frame-counter wait (`Atomics.waitAsync`) or schedule follow frames, and background output that presents the canvas.
// Each gate carries a positive control (spinner frame advancing; typing and showing the flooded Tab do submit and refresh) so a broken
// probe cannot pass as zero.
// Rerun:
//   pnpm build:test && SIGO_TEST_PERF=1 SIGO_TEST_HC="$(command -v hc)" pnpm exec playwright test \
//     --config tooling/tests/playwright.config.ts idle-zero-wake --project web

test.setTimeout(240_000);

const hc = process.env.SIGO_TEST_HC;
const SAMPLE_MS = Number(process.env.SIGO_TEST_IDLE_MS ?? 5000);
/** Main-thread animation frames per second allowed on a settled page (stray one-off frames, e.g. a late layout pass). */
const IDLE_RAF_PER_SECOND = 1;
const FLOODS = 4;

/** Agent that reports OSC 7501 states written one per line to the control file (`argv[1]`), then idles. */
const AGENT = String.raw`
import sys, time
path = sys.argv[1]
done = 0
print('AGENT-READY', flush=True)
while True:
    try:
        lines = open(path).read().split()
    except FileNotFoundError:
        lines = []
    for state in lines[done:]:
        sys.stdout.write('\x1b]7501;state=' + state + '\x1b\\')
        sys.stdout.flush()
    done = len(lines)
    time.sleep(0.05)
`;

/** Hidden-Tab load: `In progress` agent that every 100 ms rotates its OSC 0 title and writes 40 lines of 24-bit color CJK/ASCII text. */
const FLOOD = String.raw`
import sys, time
index = sys.argv[1]
spin = '⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏'
sys.stdout.write('\x1b]7501;state=working\x1b\\')
line = 0
while True:
    rows = ['\x1b]0;' + spin[line % len(spin)] + ' agent ' + index + '\x07']
    for _ in range(40):
        line += 1
        rows.append('\x1b[38;2;%d;%d;200m%s %08d 中文 日本語 한국어 mixed ASCII text\x1b[0m\r\n' % (line * 7 % 256, line * 13 % 256, 'FLOOD-' + index, line))
    sys.stdout.write(''.join(rows))
    sys.stdout.flush()
    time.sleep(0.1)
`;

interface RuntimeHook {
  mounted(): string[];
  tabScreenText(tab: string): Promise<string | undefined>;
}

interface ProbeState {
  raf: number;
  submits: number;
}

/** Count main-thread animation-frame callbacks and WebGPU queue submits from the first script on. */
async function installWakeProbe(page: Page) {
  await page.addInitScript(() => {
    const state: ProbeState = { raf: 0, submits: 0 };
    Reflect.set(window, "__wakeProbe", state);
    const native = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (callback) =>
      native((time) => {
        state.raf += 1;
        callback(time);
      });
    const queue = (globalThis as unknown as { GPUQueue?: { prototype: GPUQueue } }).GPUQueue
      ?.prototype;
    if (!queue) return;
    const submit = queue.submit;
    queue.submit = function (buffers) {
      state.submits += 1;
      Reflect.apply(submit, this, [buffers]);
    };
  });
}

const probe = (page: Page) =>
  page.evaluate(() => {
    const state = Reflect.get(window, "__wakeProbe") as ProbeState;
    return { raf: state.raf, submits: state.submits };
  });

/** Follow-pass view refreshes per terminal address (test-build hook `sigoViewRefreshes`). */
const viewRefreshes = (page: Page) =>
  page.evaluate(() => {
    const map: unknown = Reflect.get(window, "sigoViewRefreshes");
    return map instanceof Map ? Object.fromEntries(map as Map<string, number>) : {};
  });

/** Running `sigo-status-ping` CSS animations, and every running CSS animation by name. */
const runningAnimations = (page: Page) =>
  page.evaluate(() => {
    const running = document
      .getAnimations()
      .filter((animation) => animation.playState === "running")
      .map((animation) =>
        animation instanceof CSSAnimation ? animation.animationName : animation.constructor.name,
      );
    return { ping: running.filter((name) => name === "sigo-status-ping").length, running };
  });

const block = (id: string, terminal: string) => ({ id, type: "block", content: { terminal } });

async function run(socket: string, cwd: string, argv: string[]) {
  const reply = await coreRpc(socket, "terminal.run", {
    argv,
    cwd,
    no_parent: true,
    no_notify: true,
  });
  return z.object({ address: z.string() }).parse(reply.result).address;
}

/** Window focused, ripples allowed to play: the workbench pauses status motion while the window is blurred (SIGO-525). */
async function openWorkbench(page: Page, local: LocalEnvironment) {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true });
  await page.setViewportSize({ width: 1440, height: 900 });
  await local.signIn(page);
  await page.goto(local.href);
  await page
    .locator('[data-slot="sidebar-spaces"] [data-slot="space-row"]')
    .filter({ hasText: "Zero wake" })
    .click();
  await expect(page.locator(".workbench-stage")).toHaveAttribute("data-canvas-stage", "");
  await expect(page.locator("canvas[data-surface-pane]")).toHaveCount(2);
}

/** Type into the visible echo pane: a positive control proving the submit probe sees this page's presents. */
async function typeIntoEcho(page: Page, address: string) {
  await page
    .locator(`.terminal-viewport[data-scene-address="${address}"]`)
    .first()
    .click({ position: { x: 40, y: 40 } });
  await page.keyboard.type("zero-wake", { delay: 30 });
}

test.describe("Zero wake @perf", () => {
  test.skip(!hc, "Requires SIGO_TEST_HC for real terminals.");
  test.skip(!perfLane, PERF_LANE_SKIP);

  test("Pane spinner with Inbox closed: a visible quiet Tab runs no CSS animation, ~0 frames, and 0 GPU submits", async ({
    page,
  }) => {
    const root = mkdtempSync("/tmp/sigo-zero-wake-ripple-");
    const control = join(root, "agent-states");
    writeFileSync(control, "");
    let core: Awaited<ReturnType<typeof startCore>> | undefined;
    let local: LocalEnvironment | undefined;
    try {
      core = await startCore(join(root, "core"), "zw-ripple");
      const socket = core.socketPath;
      const agent = await run(socket, root, ["python3", "-u", "-c", AGENT, control]);
      const echo = await run(socket, root, ["sh", "-c", "printf 'ECHO-READY\\n'; exec cat"]);
      const { version } = z
        .object({ version: z.number() })
        .parse((await layoutRpc(socket, "doc.get")).result);
      await layoutRpc(socket, "doc.set", {
        version,
        value: {
          spaces: [
            {
              id: "zw",
              name: "Zero wake",
              folder: "",
              tabs: [
                {
                  id: "zw-front",
                  name: "Front",
                  root: {
                    id: "zw-row",
                    type: "row",
                    children: [block("zw-agent", agent), block("zw-echo", echo)],
                  },
                },
              ],
            },
          ],
        },
      });
      await installWakeProbe(page);
      local = await startLocalEnvironment({ root, coreSocket: socket });
      await openWorkbench(page, local);
      await page
        .locator('[data-slot="sidebar-inbox"]')
        .getByRole("button", { name: /^Inbox/ })
        .click();

      const activePaneDot = page.locator(
        '[data-slot="pane-card-head"] [data-slot="status-dot"][data-tone="active"]',
      );
      for (let turn = 0; turn < 3; turn++) {
        if (turn > 0) {
          appendFileSync(control, "idle\n");
          await expect(activePaneDot).toHaveCount(0);
        }
        appendFileSync(control, "working\n");
        await expect(activePaneDot).toHaveCount(1);
        await expect(activePaneDot.locator('[data-slot="status-spinner"]')).toBeVisible();
      }
      await page.waitForTimeout(1000);
      const spinner = activePaneDot.locator('[data-slot="status-spinner"]');
      const frames = new Set<string | null>();

      const before = await probe(page);
      const deadline = Date.now() + SAMPLE_MS;
      while (Date.now() < deadline) {
        frames.add(await spinner.getAttribute("data-frame"));
        await page.waitForTimeout(250);
      }
      const after = await probe(page);
      const animations = await runningAnimations(page);
      const seconds = SAMPLE_MS / 1000;
      const report = {
        rafPerSecond: (after.raf - before.raf) / seconds,
        submitsPerSecond: (after.submits - before.submits) / seconds,
        runningAnimations: animations.running,
        spinnerFrames: frames.size,
      };
      console.info("ZERO_WAKE_SPINNER", JSON.stringify(report));

      // Positive control: typing in the visible pane presents through the probed WebGPU queue.
      const typed = await probe(page);
      await typeIntoEcho(page, echo);
      await expect
        .poll(async () => (await probe(page)).submits - typed.submits, {
          message: "submits while typing",
        })
        .toBeGreaterThan(0);

      // Positive control: the shared clock kept the spinner moving through the sample.
      expect(report.spinnerFrames, "spinner frames seen while sampling").toBeGreaterThan(3);
      expect(report.runningAnimations, "running animations on a quiet page").toEqual([]);
      expect(report.rafPerSecond).toBeLessThanOrEqual(IDLE_RAF_PER_SECOND);
      expect(report.submitsPerSecond).toBe(0);
    } finally {
      await cleanUp(
        () => local?.dispose(),
        () => core?.stop(),
        () => rmSync(root, { recursive: true, force: true }),
      );
    }
  });

  test("hidden-Tab flood and title churn: 0 foreground GPU submits and 0 background view refreshes", async ({
    page,
  }) => {
    const root = mkdtempSync("/tmp/sigo-zero-wake-flood-");
    let core: Awaited<ReturnType<typeof startCore>> | undefined;
    let local: LocalEnvironment | undefined;
    try {
      core = await startCore(join(root, "core"), "zw-flood");
      const socket = core.socketPath;
      const silent = await run(socket, root, ["sh", "-c", "printf 'SILENT\\n'; exec sleep 3600"]);
      const echo = await run(socket, root, ["sh", "-c", "printf 'ECHO-READY\\n'; exec cat"]);
      const floods: string[] = [];
      for (let index = 0; index < FLOODS; index += 1)
        floods.push(await run(socket, root, ["python3", "-u", "-c", FLOOD, String(index)]));
      const { version } = z
        .object({ version: z.number() })
        .parse((await layoutRpc(socket, "doc.get")).result);
      await layoutRpc(socket, "doc.set", {
        version,
        value: {
          spaces: [
            {
              id: "zw",
              name: "Zero wake",
              folder: "",
              tabs: [
                {
                  id: "zw-front",
                  name: "Front",
                  root: {
                    id: "zw-row",
                    type: "row",
                    children: [block("zw-silent", silent), block("zw-echo", echo)],
                  },
                },
                {
                  id: "zw-flood",
                  name: "Flood",
                  root: {
                    id: "zw-flood-row",
                    type: "row",
                    children: floods.map((address, index) => block(`zw-f${index}`, address)),
                  },
                },
              ],
            },
          ],
        },
      });
      await installWakeProbe(page);
      local = await startLocalEnvironment({ root, coreSocket: socket });
      await openWorkbench(page, local);

      // Hidden terminals are mounted and presized (background Presize settles before sampling, SIGO-530).
      await expect
        .poll(
          () =>
            page.evaluate(() =>
              (Reflect.get(window, "sigoTerminalRuntime") as RuntimeHook).mounted(),
            ),
          { timeout: 30_000 },
        )
        .toEqual(expect.arrayContaining(floods));
      await expect
        .poll(
          async () => {
            const presized = new Set((await localPresizes(page)).map(({ address }) => address));
            return floods.every((address) => presized.has(address));
          },
          { timeout: 30_000 },
        )
        .toBe(true);
      await page.waitForTimeout(2000);

      const hiddenText = () =>
        page.evaluate(() =>
          (Reflect.get(window, "sigoTerminalRuntime") as RuntimeHook).tabScreenText("zw-flood"),
        );
      const textBefore = await hiddenText();
      const refreshesBefore = await viewRefreshes(page);
      const before = await probe(page);
      await page.waitForTimeout(SAMPLE_MS);
      const after = await probe(page);
      const refreshesAfter = await viewRefreshes(page);
      const textAfter = await hiddenText();
      const seconds = SAMPLE_MS / 1000;
      const backgroundRefreshes = Object.fromEntries(
        floods.map((address) => [
          address,
          (refreshesAfter[address] ?? 0) - (refreshesBefore[address] ?? 0),
        ]),
      );
      const report = {
        submits: after.submits - before.submits,
        rafPerSecond: (after.raf - before.raf) / seconds,
        backgroundRefreshes,
      };
      console.info("ZERO_WAKE_FLOOD", JSON.stringify(report));

      // Positive controls: the hidden Tab really streamed during the window (its screen moved on), and typing in the visible pane
      // submits through the probed queue.
      expect(textBefore).toContain("FLOOD-");
      expect(textAfter).toContain("FLOOD-");
      expect(textAfter).not.toBe(textBefore);
      const typed = await probe(page);
      await typeIntoEcho(page, echo);
      await expect
        .poll(async () => (await probe(page)).submits - typed.submits, {
          message: "submits while typing",
        })
        .toBeGreaterThan(0);

      expect(report.submits, "foreground GPU submits during the hidden-Tab flood").toBe(0);
      expect(
        report.backgroundRefreshes,
        "view refreshes of hidden terminals during the flood",
      ).toEqual(Object.fromEntries(floods.map((address) => [address, 0])));

      // Showing the flooded Tab catches its views up: the refresh probe counts these terminals once drawn.
      await page
        .getByRole("region", { name: "Tab bar" })
        .getByRole("tab", { name: "Flood" })
        .click();
      await expect
        .poll(async () => {
          const shown = await viewRefreshes(page);
          return floods.every((address) => (shown[address] ?? 0) > (refreshesAfter[address] ?? 0));
        })
        .toBe(true);
    } finally {
      await cleanUp(
        () => local?.dispose(),
        () => core?.stop(),
        () => rmSync(root, { recursive: true, force: true }),
      );
    }
  });
});
