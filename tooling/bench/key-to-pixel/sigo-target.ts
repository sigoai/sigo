// Sigo target for key-to-pixel (SIGO-346): a headed Chromium on this worktree's production build, connected to an
// isolated core, with the echo terminal's DOM input focused before any OS keystroke is injected.
//
// Synthetic HID keys go to whatever element holds DOM focus. Sigo forwards keys to the PTY only from a pane's
// "Terminal input" textarea; a freshly loaded workbench leaves focus on <body>, and clicking the sidebar (clickbench)
// moves it to that row, so every injected key was dropped while the pane still looked focused. This harness focuses
// the input through CDP (no OS mouse), proves a CDP key reaches the PTY, then runs cli.ts per round and re-checks
// focus afterwards.
//
//   node tooling/bench/key-to-pixel/sigo-target.ts --check          # headless self-check, no OS input
//   node tooling/bench/key-to-pixel/sigo-target.ts --select-input-source com.apple.keylayout.ABC
//
// Layout: one Tab with two panes side by side. Left: clean `zsh -f` (echo target, ROI). Right: flood terminal that
// starts writing `--flood-rate` bytes/s (flood.py) only for the flood round.
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

import { chromium, type Page } from "@playwright/test";
import { z } from "zod";

import { layoutRpc } from "../../tests/core-fixture.ts";
import { startLocalEnvironment, type LocalEnvironment } from "../../tests/local-environment.ts";
import {
  createIsolatedCoreContext,
  runHc,
  spawnCleanShell,
  type IsolatedCoreContext,
} from "../terminal-compare/bench-env.ts";
import { analyzeRun } from "./report.ts";
import { parseRunFile } from "./run-file.ts";
import { formatRoi, paneRoi } from "./sigo-roi.ts";

const HERE = import.meta.dirname;
const REPO = resolve(HERE, "../../..");
const FLOOD_SCRIPT = join(REPO, "tooling/tests/flood.py");
const ECHO_PANE = "k2p-echo-pane";
const FLOOD_PANE = "k2p-flood-pane";
const ROUNDS = ["idle", "flood"] as const;

const hcRunSchema = z.object({ address: z.string().min(1) });
const processInfoSchema = z.object({
  processInfo: z.array(z.object({ type: z.string(), id: z.number().int().positive() })),
});
const windowSchema = z.object({
  outerWidth: z.number(),
  outerHeight: z.number(),
  innerWidth: z.number(),
  innerHeight: z.number(),
  rect: z.object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() }),
});

function parseOptions() {
  const { values } = parseArgs({
    options: {
      check: { type: "boolean", default: false },
      samples: { type: "string", default: "80" },
      warmup: { type: "string", default: "5" },
      rounds: { type: "string", default: ROUNDS.join(",") },
      "flood-rate": { type: "string", default: String(25 * 1024 * 1024) },
      position: { type: "string", default: "200,120" },
      window: { type: "string", default: "1280x860" },
      "select-input-source": { type: "string" },
      "out-dir": { type: "string", default: ".scratch/key-to-pixel/runs" },
    },
  });
  const rounds = values.rounds.split(",").map((name) => {
    const round = ROUNDS.find((known) => known === name);
    if (!round) throw new Error(`--rounds takes ${ROUNDS.join(",")}, got ${name}`);
    return round;
  });
  const [left, top] = values.position.split(",").map(Number);
  const [width, height] = values.window.split("x").map(Number);
  if (![left, top, width, height].every((n) => Number.isFinite(n)))
    throw new Error("--position is x,y and --window is WxH");
  return {
    ...values,
    rounds,
    bounds: { left: left ?? 0, top: top ?? 0, width: width ?? 0, height: height ?? 0 },
  };
}

function requireBuild() {
  for (const path of ["apps/cli/dist-bin/sigo", "apps/web/dist/index.html"]) {
    if (!existsSync(join(REPO, path)))
      throw new Error(
        `${path} is missing: run \`pnpm build && pnpm build:cli\` in this worktree first.`,
      );
  }
}

/** Flood terminal: idles until `go` exists, then execs flood.py writing cumulative bytes to `stats`. */
function spawnFloodTerminal(ctx: IsolatedCoreContext, go: string, rate: string, stats: string) {
  const raw = runHc(ctx, [
    "run",
    "--bg",
    "--no-parent",
    "--no-notify",
    "--name",
    "k2p-flood",
    "/bin/sh",
    "-c",
    'while [ ! -e "$1" ]; do sleep 0.2; done; exec python3 "$2" 2000 "$3" "$4"',
    "k2p-flood",
    go,
    FLOOD_SCRIPT,
    rate,
    stats,
  ]);
  return hcRunSchema.parse(JSON.parse(raw) as unknown).address;
}

function floodBytes(stats: string): number {
  if (!existsSync(stats)) return 0;
  return Number(readFileSync(stats, "utf8").trim()) || 0;
}

function block(id: string, terminal: string) {
  return { id, type: "block", content: { terminal } };
}

async function startCore(ctx: IsolatedCoreContext, floodRate: string) {
  runHc(ctx, ["server", "start"]);
  const echo = spawnCleanShell(ctx, "k2p-echo");
  const go = join(ctx.root, "flood.go");
  const stats = join(ctx.root, "flood.bytes");
  const flood = spawnFloodTerminal(ctx, go, floodRate, stats);
  const reply = await layoutRpc(ctx.socket, "doc.set", {
    version: 0,
    value: {
      spaces: [
        {
          id: "k2p-space",
          name: "K2P",
          folder: "",
          tabs: [
            {
              id: "k2p-tab",
              name: "Echo",
              root: {
                id: "k2p-row",
                type: "row",
                children: [block(ECHO_PANE, echo), block(FLOOD_PANE, flood)],
              },
            },
          ],
        },
      ],
    },
  });
  if (!reply || typeof reply !== "object" || !("result" in reply))
    throw new Error(`Layout write failed: ${JSON.stringify(reply)}`);
  return { echo, go, stats };
}

const echoPane = (page: Page) => page.locator(`[data-layout-pane="${ECHO_PANE}"]`);

/** Describe the element holding DOM focus; `ok` only when it is the echo pane's terminal input. */
async function focusState(page: Page) {
  return page.evaluate((pane) => {
    const active = document.activeElement;
    const label = active?.getAttribute("aria-label") ?? "";
    const inPane = active?.closest("[data-layout-pane]")?.getAttribute("data-layout-pane") ?? "";
    return {
      ok: active instanceof HTMLTextAreaElement && label === "Terminal input" && inPane === pane,
      element: active
        ? `${active.tagName.toLowerCase()}[aria-label="${label}"] in pane "${inPane}"`
        : "none",
    };
  }, ECHO_PANE);
}

async function focusEchoInput(page: Page) {
  await echoPane(page).getByRole("region", { name: "Terminal screen" }).locator("canvas").click();
  const state = await focusState(page);
  if (!state.ok) throw new Error(`Terminal input did not take focus: ${state.element}`);
}

/** Type a key through CDP (not the OS) and wait for the shell to echo it, then erase it. */
async function provePtyPath(page: Page, ctx: IsolatedCoreContext, echo: string) {
  const lastLine = () => runHc(ctx, ["read", echo]).trimEnd().split("\n").at(-1) ?? "";
  await page.keyboard.press("q");
  const deadline = Date.now() + 5000;
  while (!lastLine().endsWith("q")) {
    if (Date.now() > deadline) throw new Error("CDP key did not reach the echo PTY.");
    await page.waitForTimeout(100);
  }
  await page.keyboard.press("Backspace");
  await page.waitForTimeout(300);
}

async function openWorkbench(
  local: LocalEnvironment,
  headless: boolean,
  bounds: ReturnType<typeof parseOptions>["bounds"],
) {
  const browser = await chromium.launch({
    headless,
    // Same GPU flags as the clickbench harness, so readings compare with its click latencies.
    args: [
      "--enable-unsafe-webgpu",
      "--use-angle=metal",
      "--ignore-gpu-blocklist",
      "--enable-gpu",
      `--window-size=${bounds.width},${bounds.height}`,
      `--window-position=${bounds.left},${bounds.top}`,
    ],
  });
  const context = await browser.newContext(
    headless ? { viewport: { width: bounds.width, height: bounds.height } } : { viewport: null },
  );
  const page = await context.newPage();
  if (!headless) {
    // Pin the window to the main (built-in, 120 Hz) display whichever display currently has focus.
    const cdp = await context.newCDPSession(page);
    const { windowId } = (await cdp.send("Browser.getWindowForTarget")) as { windowId: number };
    await cdp.send("Browser.setWindowBounds", { windowId, bounds: { windowState: "normal" } });
    await cdp.send("Browser.setWindowBounds", { windowId, bounds });
  }
  await local.signIn(page);
  await page.goto(local.href);
  const input = echoPane(page).getByRole("textbox", { name: "Terminal input" });
  await echoPane(page).locator("canvas").first().waitFor({ timeout: 30_000 });
  await page
    .locator("[data-scene-handoff], .workbench-tree[data-scene-sizing]")
    .first()
    .waitFor({ state: "detached", timeout: 15_000 });
  await input.waitFor({ state: "attached", timeout: 15_000 });
  const browserSession = await browser.newBrowserCDPSession();
  const info = processInfoSchema.parse(await browserSession.send("SystemInfo.getProcessInfo"));
  const pid = info.processInfo.find((p) => p.type === "browser")?.id;
  if (!pid) throw new Error("Could not find the Chromium browser process.");
  return { browser, page, pid };
}

async function measureRoi(page: Page) {
  const metrics = windowSchema.parse(
    await echoPane(page)
      .getByRole("region", { name: "Terminal screen" })
      .evaluate((el) => {
        const r = el.getBoundingClientRect();
        return {
          outerWidth: window.outerWidth,
          outerHeight: window.outerHeight,
          innerWidth: window.innerWidth,
          innerHeight: window.innerHeight,
          rect: { x: r.x, y: r.y, width: r.width, height: r.height },
        };
      }),
  );
  return paneRoi(metrics, metrics.rect);
}

function runCapture(args: string[]): Promise<number | null> {
  return new Promise((done, fail) => {
    const child = spawn(process.execPath, [join(HERE, "cli.ts"), "run", ...args], {
      cwd: REPO,
      stdio: "inherit",
    });
    child.once("error", fail);
    child.once("close", done);
  });
}

function summarize(file: string) {
  const analysis = analyzeRun(parseRunFile(readFileSync(file, "utf8")), {
    minChangedPixels: 20,
    timeoutMs: 500,
  });
  const s = analysis.summary;
  return `hits ${s?.n ?? 0}, misses ${analysis.misses}, unstable ${analysis.unstable}${
    s ? `, p50/p95/p99 ${s.p50.toFixed(1)}/${s.p95.toFixed(1)}/${s.p99.toFixed(1)} ms` : ""
  }`;
}

async function main() {
  const options = parseOptions();
  requireBuild();
  const ctx = createIsolatedCoreContext(mkdtempSync("/tmp/sigo-k2p-"));
  const version = execFileSync("git", ["rev-parse", "--short", "HEAD"], {
    cwd: REPO,
    encoding: "utf8",
  }).trim();
  let local: LocalEnvironment | undefined;
  let browser: Awaited<ReturnType<typeof openWorkbench>>["browser"] | undefined;
  try {
    const { echo, go, stats } = await startCore(ctx, options["flood-rate"]);
    console.error(`Isolated core ${ctx.socket} (echo ${echo})`);
    local = await startLocalEnvironment({ root: ctx.root, coreSocket: ctx.socket });
    const opened = await openWorkbench(local, options.check, options.bounds);
    browser = opened.browser;
    const { page, pid } = opened;
    await focusEchoInput(page);
    await provePtyPath(page, ctx, echo);
    const roi = formatRoi(await measureRoi(page));
    console.error(
      `Chromium pid ${pid}, echo ROI ${roi}, DOM focus on the echo terminal input, CDP key echoed.`,
    );

    for (const round of options.rounds) {
      if (round === "flood") {
        writeFileSync(go, "");
        await page.waitForTimeout(3000);
      }
      const before = floodBytes(stats);
      const startedAt = Date.now();
      const file = resolve(REPO, options["out-dir"], `sigo-${round}.json`);
      const args = [
        "--terminal",
        round === "idle" ? "sigo" : "sigo-flood",
        "--pid",
        String(pid),
        "--app-version",
        `git ${version} (headed Chromium)`,
        "--window",
        `${options.bounds.width}x${options.bounds.height}`,
        "--roi",
        roi,
        "--samples",
        options.samples,
        "--warmup",
        options.warmup,
        "--output",
        file,
        ...(options["select-input-source"]
          ? ["--select-input-source", options["select-input-source"]]
          : []),
      ];
      if (options.check) {
        console.error(
          `[check] ${round}: node tooling/bench/key-to-pixel/cli.ts run ${args.join(" ")}`,
        );
        if (round === "flood") await page.waitForTimeout(5000);
      } else {
        // The window may have lost focus to the shell that launched this script; bring it back before capture.
        await page.bringToFront();
        const code = await runCapture(args);
        const after = await focusState(page);
        console.error(`${round}: DOM focus after capture: ${after.element}`);
        if (code !== 0) throw new Error(`${round} capture exited with ${code}`);
        console.error(`${round}: ${summarize(file)}`);
      }
      if (round === "flood") {
        const seconds = (Date.now() - startedAt) / 1000;
        const mbps = (floodBytes(stats) - before) / seconds / 1e6;
        console.error(
          `flood: ${mbps.toFixed(1)} MB/s into the neighbouring pane over ${seconds.toFixed(0)} s`,
        );
      }
    }
  } finally {
    await browser?.close();
    await local?.dispose();
    try {
      runHc(ctx, ["server", "stop"]);
    } finally {
      rmSync(ctx.root, { recursive: true, force: true });
    }
  }
}

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
