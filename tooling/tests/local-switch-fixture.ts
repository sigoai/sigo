// Workbench switching fixture: isolated real core, probe scene markers, frame sampling, and same-frame switch assertions.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createConnection, type Socket } from "node:net";
import { basename, dirname, join } from "node:path";

import { expect, type Page } from "@playwright/test";

import { coreRpc, layoutRpc, startCore } from "./core-fixture.ts";
import { startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";
import { decodePng } from "./png-pixels.ts";
import { type FrameSampler, type SampledFrame } from "./window-frames.ts";

const hc = process.env.SIGO_TEST_HC;

type Rgb = readonly [number, number, number];
type Image = ReturnType<typeof decodePng>;
type Point = { x: number; y: number };

/** Probe color marker (probe.py: index < 4 is reddish, others bluish); index 0 is t7, followed by extraTerminals in order. */
function markerColor(index: number): Rgb {
  return index < 4 ? [180, 50 + 42 * (index % 4), 60] : [35, 50 + 42 * (index % 4), 190];
}
/** Color marker drawn by the agent Terminal in Inbox. */
const ASK_COLOR: Rgb = [90, 200, 120];
/** SIGO-345: blocked agent alone in a Space that is first reached from Inbox. */
const JUMP_COLOR: Rgb = [200, 170, 40];
/** SIGO-345: done agent on the second Tab of another Space (first display marks it read). */
const FIN_COLOR: Rgb = [150, 60, 200];
/** SIGO-462: color marker on the configured `Machine target` Space layer. */
const MACHINE_COLOR: Rgb = [40, 195, 195];
/** SIGO-462: 1x1 opaque magenta Kitty graphics image stretched over 8x3 cells on the `Machine target` pane. */
const KITTY_COLOR: Rgb = [255, 0, 255];
const KITTY_MAGENTA_BASE64 = Buffer.from([255, 0, 255, 255]).toString("base64");
const COLORS: Rgb[] = [0, 1, 2, 3, 4]
  .map(markerColor)
  .concat([ASK_COLOR, markerColor(5), JUMP_COLOR, FIN_COLOR, MACHINE_COLOR, KITTY_COLOR]);
export const SCENES = {
  a1: [0, 1],
  a2: [2],
  b1: [3],
  b2: [4],
  b3: [5],
  d1: [6],
  d2: [8],
  e1: [7],
  m1: [9, 10],
} as const;
export type Scene = keyof typeof SCENES;

export const pane = (id: string, terminal: string) => ({
  id,
  type: "block",
  content: { terminal },
});

/** Which color markers appear in the main area (to the right of sidebar), each with at least 200 pixels. */
export function markersIn(image: Image, left: number): boolean[] {
  const counts = COLORS.map(() => 0);
  for (let y = 0; y < image.height; y += 1)
    for (let x = left; x < image.width; x += 1) {
      const [r, g, b] = image.at(x, y);
      for (let index = 0; index < COLORS.length; index += 1) {
        const color = COLORS[index]!;
        if (
          Math.abs(r - color[0]) <= 3 &&
          Math.abs(g - color[1]) <= 3 &&
          Math.abs(b - color[2]) <= 3
        ) {
          counts[index]! += 1;
          break;
        }
      }
    }
  return counts.map((count) => count >= 200);
}

const distance = (a: readonly number[], b: readonly number[]) =>
  Math.max(...a.map((value, index) => Math.abs(value - (b[index] ?? 0))));

export interface SwitchReading {
  name: string;
  visit: "first" | "revisit";
  frames: number;
  /** Time from pointer release to first changed frame (sidebar or main area, ms). */
  firstChangeMs: number | undefined;
  /** Time from pointer release to first new-scene frame in the main area. */
  mainMs: number | undefined;
  /** Time from pointer release until selection state is written to DOM (MutationObserver, measured in-page). */
  selectionMs?: number | undefined;
  /** Anomalous frames checked in-page per frame: visible Pane canvas not aligned to viewport top, or "Fit view" button shown. */
  blanks?: string[];
  /** Whether the frame where selection first changed matches the first new-scene frame in the main area. */
  sameFrame: boolean;
  /** Number of frames where selection state disagrees with the main area. */
  splitFrames: number;
  /** Intermediate main-area frames: neither old nor new, or reverting to old after new appeared. */
  intermediate: number[];
  /** Per-frame timeline: main / selection (old / new / mid) and ms relative to pointer release. */
  timeline: string[];
}

/** Evaluate one switch frame by frame. `indicators` are two CSS-coordinate points whose selection color changes (old, new). */
function inspectSwitch(
  frames: readonly SampledFrame[],
  sampler: FrameSampler,
  from: readonly number[],
  to: readonly number[],
  indicators: readonly Point[],
  left: number,
  released: number,
): Omit<SwitchReading, "name" | "visit"> {
  const images = frames.map(({ png }) => decodePng(png));
  const first = images[0];
  if (!first) throw new Error("没有采到帧");
  const at = (image: Image, point: Point) =>
    image.at(Math.round(point.x + sampler.offset.x), Math.round(point.y + sampler.offset.y));
  const base = indicators.map((point) => at(first, point));
  const states = images.map((image) => {
    const seen = markersIn(image, left + sampler.offset.x);
    const fromSeen = from.every((index) => seen[index]);
    const toSeen = to.every((index) => seen[index]);
    const fromAny = from.some((index) => seen[index]);
    const toAny = to.some((index) => seen[index]);
    const main = fromSeen && !toAny ? "old" : toSeen && !fromAny ? "new" : "mid";
    // For selection state, inspect the previously selected row/Tab: it is not hovered, so its background changing from selected back to normal
    // proves the switch (the new target is under the cursor, where hover and selected backgrounds may be indistinguishable).
    const [previous] = indicators;
    const side =
      previous && distance(at(image, previous), base[0]!) > 6 ? ("new" as const) : ("old" as const);
    return { main, side };
  });
  const firstChange = states.findIndex(({ main, side }) => main !== "old" || side !== "old");
  const firstMain = states.findIndex(({ main }) => main === "new");
  const firstSide = states.findIndex(({ side }) => side === "new");
  const intermediate: number[] = [];
  let reached = false;
  states.forEach(({ main }, index) => {
    if (main === "new") reached = true;
    if (
      index >= Math.max(firstChange, 0) &&
      firstChange >= 0 &&
      (main === "mid" || (reached && main === "old"))
    )
      intermediate.push(index);
  });
  const time = (index: number) => (index >= 0 ? frames[index]!.time - released : undefined);
  return {
    frames: frames.length,
    firstChangeMs: time(firstChange),
    mainMs: time(firstMain),
    sameFrame: firstMain >= 0 && firstMain === firstSide,
    splitFrames: states.filter(({ main, side }) => main !== "mid" && main !== side).length,
    intermediate,
    timeline: states.map(
      ({ main, side }, index) => `${main}/${side}@${Math.round(frames[index]!.time - released)}`,
    ),
  };
}

/** Wall-clock timestamp of the most recent pointerup in the page (epoch ms). */
async function lastRelease(page: Page): Promise<number> {
  return page.evaluate(() => (Reflect.get(window, "__releases") as number[]).at(-1) ?? 0);
}

/** Anomalous frames within `ms` after pointer release (blank, misaligned, or showing "Fit view"). */
async function blankFrames(page: Page, released: number, ms = 600): Promise<string[]> {
  return page.evaluate(
    ([after, span]) =>
      (Reflect.get(window, "__blanks") as [number, string][])
        .filter(([time]) => time >= after && time <= after + span)
        .map(([time, what]) => `${Math.round(time - after)}ms ${what}`),
    [released, ms] as const,
  );
}

/** Milliseconds after pointer release until selection state is first written to the DOM. */
async function selectionWritten(page: Page, released: number): Promise<number | undefined> {
  const written = await page.evaluate(
    (after) => (Reflect.get(window, "__selections") as number[]).find((time) => time >= after),
    released,
  );
  return written === undefined ? undefined : written - released;
}

export async function center(selector: ReturnType<Page["locator"]>): Promise<Point> {
  const box = await selector.boundingBox();
  if (!box) throw new Error("元素不可见");
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/** Selection sample point: inside the left padding of a row or Tab (avoiding text and icons). */
async function padPoint(selector: ReturnType<Page["locator"]>): Promise<Point> {
  const box = await selector.boundingBox();
  if (!box) throw new Error("元素不可见");
  return { x: box.x + 3, y: box.y + box.height / 2 };
}

export interface Workbench {
  core: Awaited<ReturnType<typeof startCore>>;
  machineCore: Awaited<ReturnType<typeof startCore>>;
  local: LocalEnvironment;
  root: string;
  /** PTY cols/rows of each Terminal probe (t7..t11). */
  grids(): Promise<string[]>;
  ticks(): Promise<number[]>;
  presizeMachine(cols: number, rows: number): Promise<void>;
  stop(): Promise<void>;
}

/** Agent Terminal script: clears the screen, draws `color` on line 2, and reports `state` (OSC 7501) so it appears in Inbox. */
function agentScript(label: string, color: Rgb, state: string): string {
  return [
    "import sys, time",
    `sys.stdout.write('\\x1b[2J\\x1b[H${label}\\r\\n\\x1b[48;2;${color.join(";")}m' + ' ' * 12 + '\\x1b[0m')`,
    `sys.stdout.write('\\x1b]7501;state=${state}\\x1b\\\\')`,
    "sys.stdout.flush()",
    "time.sleep(3600)",
  ].join("\n");
}

/** Machine target Terminal script: draws `color` on line 2, waits for `triggerPath` once settled at pane grid size, then emits a Kitty graphics image (`KITTY_COLOR`) on lines 3-5 once and sleeps. */
function machineKittyScript(label: string, color: Rgb, triggerPath: string): string {
  const banner = `\\x1b[2J\\x1b[H${label}\\r\\n\\x1b[48;2;${color.join(";")}m' + ' ' * 12 + '\\x1b[0m\\r\\n`;
  return [
    "import os, sys, time",
    `trigger = ${JSON.stringify(triggerPath)}`,
    `sys.stdout.write('${banner}')`,
    "sys.stdout.flush()",
    "while not os.path.exists(trigger):",
    "    time.sleep(0.02)",
    `sys.stdout.write('${banner}\\x1b_Ga=T,f=32,s=1,v=1,c=8,r=3,q=2;${KITTY_MAGENTA_BASE64}\\x1b\\\\\\r\\nKITTY_READY\\r\\n')`,
    "sys.stdout.flush()",
    "time.sleep(3600)",
  ].join("\n");
}

function framedRpcPacket(payload: object): Buffer {
  const data = Buffer.from(`${JSON.stringify(payload)}\n`, "utf8");
  const header = Buffer.alloc(9);
  header.writeUInt32LE(0, 0);
  header[4] = 0;
  header.writeUInt32LE(data.length, 5);
  return Buffer.concat([header, data]);
}

function isolatedHcEnv(dir: string, socketPath: string): NodeJS.ProcessEnv {
  const pathEnv = `${dirname(hc!)}:${process.env.PATH ?? ""}`;
  return {
    PATH: pathEnv,
    HOME: dir,
    HC_SOCKET: socketPath,
    HC_SESSION: basename(dir),
    XDG_RUNTIME_DIR: dir,
    XDG_CONFIG_HOME: dir,
    XDG_STATE_HOME: dir,
    XDG_DATA_HOME: dir,
    XDG_CACHE_HOME: dir,
  };
}

/**
 * Start an isolated core + an isolated `Machine target` core and write layouts:
 * local core holds first Space (split t7|t8, t9), second Space (t10, t11, Inbox agent), fourth Space (probe, done agent), fifth Space (blocked agent)[, third Space flood];
 * `Machine target` (`remote`) holds its own Space with a color marker and Kitty graphics image to test cross-layer park/unpark switching (SIGO-462).
 */
export async function startWorkbench(flood: boolean): Promise<Workbench> {
  const root = mkdtempSync("/tmp/hb-switch-");
  const hostRoot = join(root, "core");
  const machineRoot = join(root, "machine-core");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let machineCore: Awaited<ReturnType<typeof startCore>> | undefined;
  let local: LocalEnvironment | undefined;
  try {
    core = await startCore(hostRoot, "a-1", undefined, {
      extraTerminals: ["a-2", "a-3", "b-1", "b-2", "d-1"],
      sceneMarkers: "continuous",
      floods: flood ? [{ name: "flood", history: 2000, rate: 25 * 1024 * 1024 }] : [],
    });
    machineCore = await startCore(machineRoot, "m-probe");
    const hostEnv = isolatedHcEnv(hostRoot, core.socketPath);
    const machineEnv = isolatedHcEnv(machineRoot, machineCore.socketPath);
    const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
    const via = join(root, "via-remote.sh");
    writeFileSync(
      via,
      `#!/bin/sh\nexec /usr/bin/env -i ${Object.entries(machineEnv)
        .filter((entry): entry is [string, string] => typeof entry[1] === "string")
        .map(([key, value]) => quote(`${key}=${value}`))
        .join(" ")} /bin/sh -c "$1"\n`,
      { mode: 0o700 },
    );
    execFileSync(hc!, ["machine", "add", "--temp", "--via", via, "--name", "remote"], {
      env: hostEnv,
      cwd: hostRoot,
      timeout: 20_000,
    });
    // Terminals reporting agent state (OSC 7501): each appears as an Inbox row; clicking it switches to its Space / Tab / Pane.
    const agent = (name: string, color: Rgb, state: string) => {
      const script = join(root, `${name}.py`);
      writeFileSync(script, agentScript(name.toUpperCase(), color, state));
      return (
        JSON.parse(
          execFileSync(
            hc!,
            ["run", "--bg", "--no-parent", "--no-notify", "--name", name, "python3", script],
            { env: hostEnv, cwd: hostRoot, encoding: "utf8" },
          ),
        ) as { address: string }
      ).address;
    };
    const ask = agent("ask", ASK_COLOR, "blocked:kind=question");
    const jump = agent("jump", JUMP_COLOR, "blocked:kind=question");
    const fin = agent("fin", FIN_COLOR, "done");

    const machineScript = join(root, "machine-kitty.py");
    writeFileSync(
      machineScript,
      machineKittyScript("REMOTE", MACHINE_COLOR, join(root, "emit-kitty")),
    );
    const machineTerm = (
      JSON.parse(
        execFileSync(
          hc!,
          [
            "run",
            "--bg",
            "--no-parent",
            "--no-notify",
            "--name",
            "m-kitty",
            "python3",
            machineScript,
          ],
          { env: machineEnv, cwd: machineRoot, encoding: "utf8" },
        ),
      ) as { address: string }
    ).address;

    const [a2, a3, b1, b2, d1] = core.extraAddresses ?? [];
    const reply = await layoutRpc(core.socketPath, "doc.set", {
      version: 0,
      value: {
        spaces: [
          {
            id: "sa",
            name: "甲",
            folder: "",
            tabs: [
              {
                id: "a1",
                name: "甲一",
                root: { id: "ra", type: "row", children: [pane("pa1", "t7"), pane("pa2", a2!)] },
              },
              { id: "a2", name: "甲二", root: pane("pa3", a3!) },
            ],
          },
          {
            id: "sb",
            name: "乙",
            folder: "",
            tabs: [
              { id: "b1", name: "乙一", root: pane("pb1", b1!) },
              { id: "b2", name: "乙二", root: pane("pb2", b2!) },
              { id: "b3", name: "乙三", root: pane("pb3", ask) },
            ],
          },
          {
            id: "sd",
            name: "丁",
            folder: "",
            tabs: [
              { id: "d1", name: "丁一", root: pane("pd1", d1!) },
              { id: "d2", name: "丁二", root: pane("pd2", fin) },
            ],
          },
          {
            id: "se",
            name: "戊",
            folder: "",
            tabs: [{ id: "e1", name: "戊一", root: pane("pe1", jump) }],
          },
          ...(flood
            ? [
                {
                  id: "sc",
                  name: "丙",
                  folder: "",
                  tabs: [{ id: "c1", name: "刷屏", root: pane("pc1", core.floodAddresses[0]!) }],
                },
              ]
            : []),
        ],
      },
    });
    expect(reply.result).toEqual({ version: 1 });

    const machineLayoutReply = await layoutRpc(machineCore.socketPath, "doc.set", {
      version: 0,
      value: {
        spaces: [
          {
            id: "sm",
            name: "remote",
            folder: "",
            tabs: [{ id: "m1", name: "remote-1", root: pane("pm1", machineTerm) }],
          },
        ],
      },
    });
    expect(machineLayoutReply.result).toEqual({ version: 1 });

    await expect(async () => {
      const remoteGet = await coreRpc(core!.socketPath, "terminal.get", {
        terminal: `remote/${machineTerm}`,
      });
      expect(remoteGet.result).toMatchObject({
        address: `remote/${machineTerm}`,
        state: "live",
      });
    }).toPass({ timeout: 15_000 });

    local = await startLocalEnvironment({ root, coreSocket: core.socketPath });
    const startedCore = core;
    const startedMachineCore = machineCore;
    const startedLocal = local;
    let machineViewer: Socket | undefined;
    const probes = () =>
      Promise.all([
        startedCore.probe(),
        ...[0, 1, 2, 3].map((index) => startedCore.probeExtra!(index)),
      ]);
    return {
      core: startedCore,
      machineCore: startedMachineCore,
      local: startedLocal,
      root,
      grids: async () => (await probes()).map(({ grid }) => grid.join("x")),
      ticks: async () => (await probes()).map(({ tick }) => tick ?? 0),
      async presizeMachine(cols: number, rows: number) {
        // Keep the active viewer open until stop(): core reverts PTY dimensions to 200x120 when the last active viewer disconnects (SIGO-355).
        machineViewer?.destroy();
        const socket = createConnection(startedMachineCore.socketPath);
        machineViewer = socket;
        await new Promise<void>((resolve, reject) => {
          socket.once("connect", resolve);
          socket.once("error", reject);
        });
        const helloReply = new Promise<void>((resolve, reject) => {
          let buffered = "";
          const onData = (chunk: Buffer) => {
            buffered += chunk.toString("utf8");
            if (buffered.includes("\n")) {
              socket.off("data", onData);
              resolve();
            }
          };
          socket.on("data", onData);
          socket.once("error", reject);
        });
        socket.write(
          `${JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "hello",
            params: { generation: 1, framed: true },
          })}\n`,
        );
        await helloReply;
        // Drain subsequent channel output frames so the socket send buffer on core never stalls.
        socket.resume();
        socket.write(
          framedRpcPacket({
            jsonrpc: "2.0",
            id: 2,
            method: "terminal.attach",
            params: { terminal: machineTerm, cols, rows, observe: false },
          }),
        );
        await expect(async () => {
          const info = await coreRpc(startedMachineCore.socketPath, "terminal.get", {
            terminal: machineTerm,
          });
          expect(info.result).toMatchObject({ cols, rows });
        }).toPass({ timeout: 10_000 });
      },
      async stop() {
        machineViewer?.destroy();
        await startedLocal.dispose();
        try {
          execFileSync(hc!, ["machine", "rm", "remote"], {
            env: hostEnv,
            cwd: hostRoot,
            timeout: 10_000,
          });
        } catch {
          // Best-effort disconnect before stopping both isolated cores.
        }
        for (const address of ["t7", machineTerm]) {
          try {
            execFileSync(hc!, ["kill", address], {
              env: machineEnv,
              cwd: machineRoot,
              stdio: "ignore",
              timeout: 10_000,
            });
          } catch {
            // Terminal may already have exited.
          }
        }
        try {
          await startedCore.stop();
        } finally {
          try {
            await startedMachineCore.stop();
          } finally {
            rmSync(root, { recursive: true, force: true });
          }
        }
      },
    };
  } catch (error) {
    await local?.dispose().catch(() => undefined);
    await core?.stop().catch(() => undefined);
    await machineCore?.stop().catch(() => undefined);
    rmSync(root, { recursive: true, force: true });
    throw error;
  }
}

export const activePanes = (page: Page) =>
  page.locator(".workbench-layer:not([data-layer-hidden]) > .workbench-panes");
const activeStage = (page: Page) => activePanes(page).locator(".workbench-stage");

/** Workbench terminal runtime hook (ADR-0049): hidden Tabs have no DOM, so their terminals are read from the runtime. */
interface RuntimeHook {
  mounted(): string[];
  tabScreenText(tab: string): Promise<string | undefined>;
  tabGrid(tab: string): { cols: number; rows: number } | undefined;
}

async function tabScreen(page: Page, tab: string): Promise<string | undefined> {
  return page.evaluate(async (tab) => {
    const runtime = Reflect.get(window, "sigoTerminalRuntime") as RuntimeHook | undefined;
    return runtime?.tabScreenText(tab);
  }, tab);
}

const readMachineScreen = (page: Page) => tabScreen(page, "m1");

async function hiddenLayerSurfaceSizes(page: Page): Promise<[number, number][]> {
  return page.evaluate(() =>
    [
      ...document.querySelectorAll<HTMLCanvasElement>(
        ".workbench-layer[data-layer-hidden] > .workbench-panes .workbench-stage canvas[data-terminal-surface]",
      ),
    ].map((canvas) => [canvas.width, canvas.height]),
  );
}

export async function openWorkbench(page: Page, workbench: Workbench, backend: "auto" | "webgl2") {
  await page.addInitScript(
    ({ backend }) => {
      if (backend !== "auto") localStorage.setItem("sigo:debug:render-backend", backend);
      const releases: number[] = [];
      Reflect.set(window, "__releases", releases);
      addEventListener(
        "pointerup",
        (event) => releases.push(performance.timeOrigin + event.timeStamp),
        true,
      );
      // Verify visible Panes every frame: first row aligns to viewport top (drawing from origin without exposing
      // empty rows at the bottom of a large grid or top of scrollback) and no "Fit view" button appears. Record anomalies only.
      const blanks: [number, string][] = [];
      Reflect.set(window, "__blanks", blanks);
      const watch = () => {
        for (const viewport of document.querySelectorAll<HTMLElement>(".terminal-viewport")) {
          if (
            !viewport.offsetParent ||
            viewport.closest("[hidden]") ||
            viewport.closest("[data-layer-hidden]")
          )
            continue;
          const marker = viewport.querySelector("canvas[data-surface-pane]");
          if (!marker) continue;
          const offset = Math.round(
            marker.getBoundingClientRect().top - viewport.getBoundingClientRect().top,
          );
          const fit = [
            ...(viewport.closest("[data-layout-pane]")?.querySelectorAll("button") ?? []),
          ].some((button) => button.textContent === "Fit view");
          if (Math.abs(offset) > 24 || fit)
            blanks.push([
              performance.timeOrigin + performance.now(),
              `${viewport.dataset.sceneAddress ?? "?"} offset=${offset}${fit ? " 完整画面" : ""}`,
            ]);
        }
        requestAnimationFrame(watch);
      };
      requestAnimationFrame(watch);
      // Timestamp when selection state is written to DOM (data-selected changes on sidebar rows and Tabs) to separate React commit latency.
      const selections: number[] = [];
      Reflect.set(window, "__selections", selections);
      new MutationObserver(() =>
        selections.push(performance.timeOrigin + performance.now()),
      ).observe(document, { subtree: true, attributes: true, attributeFilter: ["data-selected"] });
    },
    { backend },
  );
  await page.setViewportSize({ width: 1200, height: 760 });
  await workbench.local.signIn(page);
  await page.goto(workbench.local.href);
  await spaceRow(page, "甲").click();
  await expect(activeStage(page)).toHaveAttribute("data-canvas-stage", "");
  if (backend === "webgl2")
    await expect(activeStage(page)).toHaveAttribute("data-canvas-backend", "webgl2");
  // All local Terminals plus the configured Machine target Terminal stay mounted on resident SABs in the runtime, while only the
  // shown Tab has cards in the document (ADR-0049).
  await expect
    .poll(
      () =>
        page.evaluate(
          () => (Reflect.get(window, "sigoTerminalRuntime") as RuntimeHook).mounted().length,
        ),
      { timeout: 30_000 },
    )
    .toBeGreaterThanOrEqual(9);
  await expect(page.locator(".workbench-tree")).toHaveCount(1);
  await expect.poll(() => readMachineScreen(page), { timeout: 30_000 }).toContain("REMOTE");
  await expect(activePanes(page).locator('[data-slot="pane-card"]:visible')).toHaveCount(2);
  // Hidden Machine target layer stays parked on 1x1 without keeping a full-size DOM swapchain canvas.
  expect(await hiddenLayerSurfaceSizes(page)).toEqual([]);
  await expect.poll(async () => shownScene(page, await sidebarRight(page))).toBe("a1");
}

export const spaceRow = (page: Page, name: string) =>
  page.locator('[data-slot="sidebar-spaces"] [data-slot="space-row"]').filter({ hasText: name });
const tabOf = (page: Page, name: string) =>
  page.getByRole("region", { name: "Tab bar" }).getByRole("tab", { name });

/** Which Workbench scene is currently shown on screen (in the screenshot). */
export async function shownScene(page: Page, left: number): Promise<Scene | undefined> {
  const seen = markersIn(decodePng(await page.screenshot()), left);
  return (Object.keys(SCENES) as Scene[]).find((scene) =>
    seen.every(
      (present, index) => present === (SCENES[scene] as readonly number[]).includes(index),
    ),
  );
}

export async function sidebarRight(page: Page) {
  const box = await page.getByRole("complementary", { name: "Sidebar" }).boundingBox();
  return Math.ceil((box?.x ?? 0) + (box?.width ?? 0)) + 2;
}

/** One switch: hover over the target first (so hover background is not counted as a change), then press and release during sampling. */
export async function switchOnce(
  page: Page,
  sampler: FrameSampler,
  target: ReturnType<Page["locator"]>,
  oldIndicator: ReturnType<Page["locator"]>,
  from: Scene,
  to: Scene,
): Promise<Omit<SwitchReading, "name" | "visit">> {
  const point = await center(target);
  const indicators = [await padPoint(oldIndicator), await padPoint(target)];
  await page.mouse.move(point.x, point.y);
  await page.waitForTimeout(250);
  const left = await sidebarRight(page);
  const frames = await sampler.sample(async () => {
    await page.mouse.down();
    await page.mouse.up();
  });
  const released = await lastRelease(page);
  const selectionMs = await selectionWritten(page, released);
  // Move cursor away so the next sample does not start with hover state.
  await page.mouse.move(600, 10);
  await expect.poll(() => shownScene(page, left)).toBe(to);
  return {
    ...inspectSwitch(frames, sampler, SCENES[from], SCENES[to], indicators, left, released),
    selectionMs,
    blanks: await blankFrames(page, released),
  };
}

/** Main scenario: sample Space, Tab, and Inbox switches (first visit and revisit); check background updates and PTY dimensions mid-run. */
export async function runSwitches(page: Page, sampler: FrameSampler, workbench: Workbench) {
  const readings: SwitchReading[] = [];
  const record = async (
    name: string,
    visit: SwitchReading["visit"],
    run: Promise<Omit<SwitchReading, "name" | "visit">>,
  ) => readings.push({ name, visit, ...(await run) });
  const space = (name: string) => spaceRow(page, name);
  const tab = (name: string) => tabOf(page, name);

  // Local path no longer uses legacy scene handoff: preparing, prewarm, and speculative markers never appear during switches.
  await page.evaluate(() => {
    const seen: string[] = [];
    Reflect.set(window, "__oldHandoff", seen);
    const names = ["data-preparing", "data-scene-prewarm", "data-scene-speculative"];
    new MutationObserver((records) => {
      for (const record of records) {
        if (record.attributeName && (record.target as Element).hasAttribute(record.attributeName))
          seen.push(record.attributeName);
        for (const node of record.addedNodes)
          if (node instanceof Element)
            for (const name of names)
              if (node.closest(`[${name}]`) ?? node.querySelector(`[${name}]`)) seen.push(name);
      }
    }).observe(document.body, {
      attributes: true,
      childList: true,
      subtree: true,
      attributeFilter: names,
    });
    for (const name of names) if (document.querySelector(`[${name}]`)) seen.push(name);
  });

  // Background Tab updates continuously: the second Tab of the first Space has never been shown, yet its SAB TICK matches the probe.
  const left = await sidebarRight(page);
  await page.waitForTimeout(1200);
  const hiddenTick = Number(/TICK-(\d+)/.exec((await tabScreen(page, "a2")) ?? "")?.[1] ?? -1);
  const probeTick = (await workbench.ticks())[2]!;
  expect(probeTick).toBeGreaterThan(3);
  expect(Math.abs(probeTick - hiddenTick)).toBeLessThanOrEqual(3);

  await record(
    "space 甲→乙",
    "first",
    switchOnce(page, sampler, space("乙"), space("甲"), "a1", "b1"),
  );
  await record(
    "space 乙→甲",
    "revisit",
    switchOnce(page, sampler, space("甲"), space("乙"), "b1", "a1"),
  );
  await record(
    "tab 甲一→甲二",
    "first",
    switchOnce(page, sampler, tab("甲二"), tab("甲一"), "a1", "a2"),
  );
  // After first display, PTY size is settled locally to the Pane size and stays unchanged across back-and-forth switches.
  await page.waitForTimeout(500);
  await record(
    "tab 甲二→甲一",
    "revisit",
    switchOnce(page, sampler, tab("甲一"), tab("甲二"), "a2", "a1"),
  );
  await record(
    "space 甲→乙",
    "revisit",
    switchOnce(page, sampler, space("乙"), space("甲"), "a1", "b1"),
  );
  await record(
    "tab 乙一→乙二",
    "first",
    switchOnce(page, sampler, tab("乙二"), tab("乙一"), "b1", "b2"),
  );
  await record(
    "tab 乙二→乙一",
    "revisit",
    switchOnce(page, sampler, tab("乙一"), tab("乙二"), "b2", "b1"),
  );
  await record(
    "tab 乙一→乙二",
    "revisit",
    switchOnce(page, sampler, tab("乙二"), tab("乙一"), "b1", "b2"),
  );
  await page.waitForTimeout(500);
  const settled = await workbench.grids();
  // Inbox: click the agent row to switch to the third Tab in the second Space (same Space), then switch from the first Space (cross-Space).
  const inbox = page.locator('[data-slot="inbox-row"]').filter({ hasText: "ask" });
  await expect(inbox).toBeVisible();
  await record("inbox →乙三", "first", switchOnce(page, sampler, inbox, tab("乙二"), "b2", "b3"));
  await record(
    "space 乙→甲",
    "revisit",
    switchOnce(page, sampler, space("甲"), space("乙"), "b3", "a1"),
  );
  await record(
    "inbox 甲→乙三",
    "revisit",
    switchOnce(page, sampler, inbox, space("甲"), "a1", "b3"),
  );
  await record(
    "space 乙→甲",
    "revisit",
    switchOnce(page, sampler, space("甲"), space("乙"), "b3", "a1"),
  );
  // SIGO-345: paths the same-machine clickbench flagged. Another Space reached for the first time, then its second Tab
  // shown for the first time (its done agent is marked read on display); then an Inbox row jumps to a blocked agent
  // in a Space never shown before. Each must switch in one frame with no intermediate frame.
  await record(
    "space 甲→丁",
    "first",
    switchOnce(page, sampler, space("丁"), space("甲"), "a1", "d1"),
  );
  await record(
    "tab 丁一→丁二",
    "first",
    switchOnce(page, sampler, tab("丁二"), tab("丁一"), "d1", "d2"),
  );
  const jump = page.locator('[data-slot="inbox-row"]').filter({ hasText: "jump" });
  await expect(jump).toBeVisible();
  await record("inbox 丁→戊", "first", switchOnce(page, sampler, jump, space("丁"), "d2", "e1"));
  await record(
    "space 戊→甲",
    "revisit",
    switchOnce(page, sampler, space("甲"), space("戊"), "e1", "a1"),
  );
  // SIGO-462: Cross-layer switches between local default core Space and configured Machine target Space.
  // Presize the remote PTY to the settled single-pane grid and emit the Kitty APC once while the Machine target
  // layer is still cold-parked on 1x1, so `SCENES.m1` requires BOTH `MACHINE_COLOR` and `KITTY_COLOR` on frame 0
  // of `First Visit` and retains its Kitty graphics texture across repeated park/unpark `Revisit` cycles.
  const [machineCols, machineRows] = settled[2]!.split("x").map(Number);
  await workbench.presizeMachine(machineCols!, machineRows!);
  await expect
    .poll(
      () =>
        page.evaluate(() =>
          (Reflect.get(window, "sigoTerminalRuntime") as RuntimeHook).tabGrid("m1"),
        ),
      { timeout: 15_000 },
    )
    .toEqual({ cols: machineCols, rows: machineRows });
  writeFileSync(join(workbench.root, "emit-kitty"), "1");
  await expect.poll(() => readMachineScreen(page), { timeout: 30_000 }).toContain("KITTY_READY");
  expect(await hiddenLayerSurfaceSizes(page)).toEqual([]);

  await record(
    "machine alpha->remote",
    "first",
    switchOnce(page, sampler, space("remote"), space("甲"), "a1", "m1"),
  );
  expect(await hiddenLayerSurfaceSizes(page)).toEqual([]);

  await record(
    "machine remote->alpha",
    "revisit",
    switchOnce(page, sampler, space("甲"), space("remote"), "m1", "a1"),
  );
  expect(await hiddenLayerSurfaceSizes(page)).toEqual([]);

  await record(
    "machine alpha->remote",
    "revisit",
    switchOnce(page, sampler, space("remote"), space("甲"), "a1", "m1"),
  );
  expect(await hiddenLayerSurfaceSizes(page)).toEqual([]);

  await record(
    "machine remote->alpha",
    "revisit",
    switchOnce(page, sampler, space("甲"), space("remote"), "m1", "a1"),
  );
  expect(await hiddenLayerSurfaceSizes(page)).toEqual([]);

  // Local back-and-forth switches keep PTY dimensions unchanged (real probe).
  expect(await workbench.grids()).toEqual(settled);
  expect(await shownScene(page, left)).toBe("a1");
  expect(await page.evaluate(() => Reflect.get(window, "__oldHandoff") as string[])).toEqual([]);
  return { readings, settled };
}

export function summarize(readings: readonly SwitchReading[]) {
  return readings.map(
    ({
      name,
      visit,
      firstChangeMs,
      mainMs,
      selectionMs,
      sameFrame,
      intermediate,
      blanks,
      frames,
      timeline,
    }) => ({
      timeline: timeline.filter((entry) => !/^(old\/old|new\/new)@/.test(entry)),
      name,
      visit,
      firstChangeMs: firstChangeMs && Math.round(firstChangeMs * 10) / 10,
      mainMs: mainMs && Math.round(mainMs * 10) / 10,
      selectionMs: selectionMs && Math.round(selectionMs * 10) / 10,
      sameFrame,
      intermediate: intermediate.length,
      blanks: blanks?.length ?? 0,
      frames,
    }),
  );
}
