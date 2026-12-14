import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

import { expect, test, type Locator, type Page, type Worker } from "@playwright/test";

import { evidenceDir, layoutRpc, startCore } from "./core-fixture.ts";
import { runDevices, runDevicesAsync } from "./host-daemon-fixture.ts";
import { startLinkedEnvironment } from "./linked-environment.ts";
import { localMounts } from "./local-environment.ts";
import { decodePng } from "./png-pixels.ts";
import { cdpSampler, type FrameSampler, type SampledFrame } from "./window-frames.ts";

// SIGO-293 (ADR-0028 "Mount policy"): remote computers opened via Relay use the new local presentation path -- Relay forwards the same binary records end-to-end encrypted,
// and remote core terminals mount per policy (all in active Space, 8 most recently visited, 2 MB/s per computer). Real isolated core + local Worker
// (Account + Relay + hosted static site reading apps/web/dist and _headers) + real Host daemon linked to Account via `sigo login`.
// Inspect switches frame-by-frame (CDP screencast): mounted switches complete on the same frame with 0 intermediate frames; unmounted keeps old frame until first screen arrives and switches on that frame.
// Also verifies: static site cross-origin isolation, disconnecting least-recently-viewed stream at bandwidth cap, auto-recovery redrawing latest screen after disconnect, and clearing screen on revoke; records first-screen and echo timings.
//   SIGO_TEST_HC="$(command -v hc)" pnpm exec playwright test \
//     --config tooling/tests/playwright.config.ts tooling/tests/relay-local-presentation.spec.ts --project web

const hc = process.env.SIGO_TEST_HC;
test.skip(!hc, "需要 SIGO_TEST_HC（真实 core）。");
test.setTimeout(360_000);

const GPU_ARGS = [
  "--enable-unsafe-webgpu",
  ...(process.platform === "darwin" ? ["--use-angle=metal"] : []),
  "--ignore-gpu-blocklist",
  "--enable-gpu",
];
test.use({ launchOptions: { args: GPU_ARGS } });

const MB = 1024 * 1024;

type Rgb = readonly [number, number, number];
type Image = ReturnType<typeof decodePng>;
type Point = { x: number; y: number };

/** Probe color markers (probe.py: indices < 4 are reddish, others bluish); index 0 is t7, followed by extraTerminals in order. */
function markerColor(index: number): Rgb {
  return index < 4 ? [180, 50 + 42 * (index % 4), 60] : [35, 50 + 42 * (index % 4), 190];
}
const COLORS: Rgb[] = [0, 1, 2, 3, 4].map(markerColor);
const SCENES = { a1: [0, 1], a2: [2], b1: [3], b2: [4] } as const;
type Scene = keyof typeof SCENES;

const pane = (id: string, terminal: string) => ({ id, type: "block", content: { terminal } });

function markersIn(image: Image, left: number): boolean[] {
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

interface SwitchReading {
  name: string;
  /** Whether the target terminal was mounted at switch time (mounted switches on the same frame; unmounted waits for first screen). */
  mounted: boolean;
  frames: number;
  /** Delay from release to first new-scene frame in main stage (first-screen latency when unmounted). */
  mainMs: number | undefined;
  /** Intermediate frames in main stage: anything other than old/new (blank, mixed, missing marker), or reverting to old after new appeared. */
  intermediate: number[];
  timeline: string[];
}

function inspectSwitch(
  frames: readonly SampledFrame[],
  from: readonly number[],
  to: readonly number[],
  left: number,
  released: number,
) {
  const states = frames.map(({ png }) => {
    const seen = markersIn(decodePng(png), left);
    const fromSeen = from.every((index) => seen[index]);
    const toSeen = to.every((index) => seen[index]);
    const fromAny = from.some((index) => seen[index]);
    const toAny = to.some((index) => seen[index]);
    return fromSeen && !toAny ? "old" : toSeen && !fromAny ? "new" : "mid";
  });
  const firstMain = states.indexOf("new");
  const intermediate: number[] = [];
  let reached = false;
  states.forEach((state, index) => {
    if (state === "new") reached = true;
    if (state === "mid" || (reached && state === "old")) intermediate.push(index);
  });
  return {
    frames: frames.length,
    mainMs: firstMain >= 0 ? frames[firstMain]!.time - released : undefined,
    intermediate,
    timeline: states.map(
      (state, index) => `${state}@${Math.round(frames[index]!.time - released)}`,
    ),
  };
}

/** Start a clean bash (fixed `$ ` prompt) in the isolated core for echo measurements; runs `script` instead if provided. */
function startShell(coreRoot: string, socket: string, script?: { name: string; command: string }) {
  const env = {
    PATH: process.env.PATH,
    HOME: coreRoot,
    HC_SESSION: basename(coreRoot),
    HC_SOCKET: socket,
    XDG_RUNTIME_DIR: coreRoot,
    XDG_CONFIG_HOME: coreRoot,
    XDG_STATE_HOME: coreRoot,
    XDG_DATA_HOME: coreRoot,
    XDG_CACHE_HOME: coreRoot,
  };
  const output = execFileSync(
    hc ?? "hc",
    [
      "run",
      "--bg",
      "--no-parent",
      "--no-notify",
      "--name",
      script?.name ?? "shell",
      "env",
      "PS1=$ ",
      "TERM=xterm-256color",
      "bash",
      "--norc",
      "--noprofile",
      ...(script ? ["-c", script.command] : ["-i"]),
    ],
    { env, cwd: coreRoot, encoding: "utf8", timeout: 10_000 },
  );
  return (JSON.parse(output) as { address: string }).address;
}

const spaceRow = (page: Page, name: string) =>
  page.locator('[data-slot="sidebar-spaces"] [data-slot="space-row"]').filter({ hasText: name });
const tabOf = (page: Page, name: string) =>
  page.getByRole("region", { name: "Tab bar" }).getByRole("tab", { name });

async function sidebarRight(page: Page) {
  // After revoke, the workbench may replace the entire page with a notice without a sidebar, possibly between two calls from the test
  // process (counting it and then waiting on its box timed out when it went away in between). Read it once inside the page instead.
  const right = await page.evaluate(() => {
    const box = document.querySelector('aside[aria-label="Sidebar"]')?.getBoundingClientRect();
    return (box?.x ?? 0) + (box?.width ?? 0);
  });
  return Math.ceil(right) + 2;
}

async function shownScene(page: Page): Promise<Scene | undefined> {
  const seen = markersIn(decodePng(await page.screenshot()), await sidebarRight(page));
  return (Object.keys(SCENES) as Scene[]).find((scene) =>
    seen.every(
      (present, index) => present === (SCENES[scene] as readonly number[]).includes(index),
    ),
  );
}

async function center(locator: Locator): Promise<Point> {
  const box = await locator.boundingBox();
  if (!box) throw new Error("元素不可见");
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

interface RemoteMounts {
  mounted: string[];
  ready: string[];
}

/** Mount policy state for this remote computer (test-build instrumentation hook). */
function remoteMounts(page: Page, environmentId: string) {
  return page.evaluate((id) => {
    const hooks = Reflect.get(window, "sigoRemoteMounts") as
      | Record<string, () => RemoteMounts>
      | undefined;
    return hooks?.[id]?.();
  }, environmentId);
}

const keyOf = (address: string) => `\u0000${address}`;
const has = (keys: readonly string[] | undefined, address: string) =>
  !!keys?.some((key) => key.endsWith(keyOf(address)));

/** Text drawn on a main-stage pane canvas (placeholder marker on single canvas). */
function paneText(page: Page, tab: string) {
  return page.evaluate(async (tabId) => {
    const host = Reflect.get(window, "sigoTerminalScreen") as
      | { screenText(element: Element): Promise<string | undefined> }
      | undefined;
    const marker = document.querySelector(`[data-scene-tab="${tabId}"] canvas[data-surface-pane]`);
    return marker && host ? ((await host.screenText(marker)) ?? "") : undefined;
  }, tab);
}

function quantile(values: readonly number[], q: number) {
  const sorted = [...values].toSorted((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * q) - 1))] ?? 0;
}

// Hold the first output from the resumed mount longer than the first-screen settle timer.
async function delayReconnectReplay(worker: Worker, mountId: number) {
  await worker.evaluate((targetMount) => {
    let resumed = false;
    let delayed = false;

    const subscribe = MessagePort.prototype.addEventListener;
    Reflect.set(
      MessagePort.prototype,
      "addEventListener",
      function (
        this: MessagePort,
        type: string,
        callback: EventListenerOrEventListenerObject | null,
        options?: boolean | AddEventListenerOptions,
      ) {
        if (!callback) return;
        if (type !== "message" || typeof callback !== "function")
          return subscribe.call(this, type, callback, options);
        subscribe.call(
          this,
          type,
          (event: Event) => {
            const frame: unknown = event instanceof MessageEvent ? event.data : undefined;
            if (
              delayed ||
              !frame ||
              typeof frame !== "object" ||
              !("kind" in frame) ||
              frame.kind !== "data" ||
              !("bytes" in frame) ||
              !(frame.bytes instanceof ArrayBuffer)
            ) {
              callback.call(this, event);
              return;
            }
            const bytes = new DataView(frame.bytes);
            for (let offset = 0; offset + 9 <= bytes.byteLength;) {
              const recordBytes = bytes.getUint32(offset, true);
              if (recordBytes < 5 || offset + 4 + recordBytes > bytes.byteLength) break;
              if (bytes.getUint32(offset + 5, true) === targetMount) {
                const kind = bytes.getUint8(offset + 4);
                if (kind === 0x4c) resumed = true;
                if (kind === 0x44 && resumed) {
                  delayed = true;
                  setTimeout(() => {
                    Reflect.set(globalThis, "sigoReplayReleased", true);
                    callback.call(this, event);
                  }, 150);
                  return;
                }
              }
              offset += 4 + recordBytes;
            }
            callback.call(this, event);
          },
          options,
        );
      },
    );
  }, mountId);
}

test("relay presentation preserves scenes, echo under flood, and the screen across restart", async ({
  browser,
}, testInfo) => {
  const root = mkdtempSync("/tmp/sigo-relay-present-");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let linked: Awaited<ReturnType<typeof startLinkedEnvironment>> | undefined;
  const context = await browser.newContext({ viewport: { width: 1200, height: 760 } });
  const evidence = evidenceDir("SIGO-293");
  const report: Record<string, unknown> = {};
  const readingsFile = `relay-local-presentation-${testInfo.repeatEachIndex}`;
  try {
    const socket = join(root, "core.sock");
    const coreRoot = join(root, "core");
    core = await startCore(coreRoot, "a-1", socket, {
      extraTerminals: ["a-2", "a-3", "b-1", "b-2"],
      sceneMarkers: "continuous",
      floods: [{ name: "flood", history: 200, rate: 3 * MB }],
    });
    const shell = startShell(coreRoot, socket);
    const [a2, a3, b1, b2] = core.extraAddresses ?? [];
    const flood = core.floodAddresses[0]!;
    const { version } = (await layoutRpc(socket, "doc.get")).result as { version: number };
    await layoutRpc(socket, "doc.set", {
      version,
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
              { id: "a3", name: "甲三", root: pane("pa4", shell) },
            ],
          },
          {
            id: "sb",
            name: "乙",
            folder: "",
            tabs: [
              { id: "b1", name: "乙一", root: pane("pb1", b1!) },
              { id: "b2", name: "乙二", root: pane("pb2", b2!) },
            ],
          },
          {
            id: "sc",
            name: "丙",
            folder: "",
            tabs: [{ id: "c1", name: "刷屏", root: pane("pc1", flood) }],
          },
        ],
      },
    });
    linked = await startLinkedEnvironment({ browser, root, coreSocket: socket });
    const environmentId = linked.target.environmentId;

    const page = await context.newPage();
    await page.addInitScript(() => {
      const releases: number[] = [];
      Reflect.set(window, "__releases", releases);
      addEventListener(
        "pointerup",
        (event) => releases.push(performance.timeOrigin + event.timeStamp),
        true,
      );
    });
    // Terminals open only the data channel (Relay /api/terminal/records tunnel).
    await linked.signIn(page);
    await page.goto(linked.remoteHref);
    await linked.confirmDevices(page);

    // Static site (hosted Web) cross-origin isolation: _headers COOP same-origin + COEP require-corp + CORP same-origin (SIGO-295).
    expect(await page.evaluate(() => crossOriginIsolated)).toBe(true);
    const headers = (await page.request.get(linked.site.entry)).headers();
    expect(headers["cross-origin-opener-policy"]).toBe("same-origin");
    expect(headers["cross-origin-embedder-policy"]).toBe("require-corp");
    expect(headers["cross-origin-resource-policy"]).toBe("same-origin");

    await spaceRow(page, "甲").click();
    await expect(page.locator(".workbench-stage[data-canvas-stage]")).toBeVisible({
      timeout: 60_000,
    });
    await expect.poll(() => shownScene(page), { timeout: 60_000 }).toBe("a1");
    const originalMount = (await localMounts(page)).findLast(({ address }) => address === "t7");
    if (!originalMount) throw new Error("The original probe mount was not recorded.");
    // Mount policy: all terminals in current Space (A) are mounted; untouched terminals in B and C are not mounted.
    await expect
      .poll(async () => {
        const state = await remoteMounts(page, environmentId);
        return [a3!, shell].every((address) => has(state?.ready, address));
      })
      .toBe(true);
    const initial = await remoteMounts(page, environmentId);
    expect(has(initial?.mounted, b1!) || has(initial?.mounted, flood)).toBe(false);

    const sampler: FrameSampler = cdpSampler(page);
    const readings: SwitchReading[] = [];
    report.switches = readings;
    async function switchTo(
      name: string,
      target: Locator,
      from: Scene,
      to: Scene,
      mounted: boolean,
    ) {
      const point = await center(target);
      await page.mouse.move(point.x, point.y);
      await page.waitForTimeout(250);
      const left = await sidebarRight(page);
      const frames = await sampler.sample(async () => {
        await page.mouse.down();
        await page.mouse.up();
      }, 1500);
      const released = await page.evaluate(
        () => (Reflect.get(window, "__releases") as number[]).at(-1) ?? 0,
      );
      await page.mouse.move(600, 10);
      await expect.poll(() => shownScene(page), { timeout: 15_000 }).toBe(to);
      const reading = {
        name,
        mounted,
        ...inspectSwitch(frames, SCENES[from], SCENES[to], left, released),
      };
      readings.push(reading);
      return reading;
    }

    // 1. Tabs within current Space (already mounted): same-frame switch.
    expect(
      (await switchTo("tab 甲一→甲二", tabOf(page, "甲二"), "a1", "a2", true)).intermediate,
    ).toEqual([]);
    expect(
      (await switchTo("tab 甲二→甲一", tabOf(page, "甲一"), "a2", "a1", true)).intermediate,
    ).toEqual([]);
    // 2. Unmounted Space: main stage keeps old scene (no blank or partial frame) and switches on the frame when first screen arrives.
    const cold = await switchTo("space 甲→乙（未挂载）", spaceRow(page, "乙"), "a1", "b1", false);
    expect(cold.intermediate).toEqual([]);
    expect(cold.timeline.some((entry) => entry.startsWith("old@"))).toBe(true);
    // 3. Switching to B mounts all of B; returning to A hits recently-visited mounts and also switches on the same frame.
    expect(
      (await switchTo("tab 乙一→乙二", tabOf(page, "乙二"), "b1", "b2", true)).intermediate,
    ).toEqual([]);
    expect(
      (await switchTo("space 乙→甲（最近访问）", spaceRow(page, "甲"), "b2", "a1", true))
        .intermediate,
    ).toEqual([]);
    expect(
      (await switchTo("space 甲→乙（最近访问）", spaceRow(page, "乙"), "a1", "b2", true))
        .intermediate,
    ).toEqual([]);
    await switchTo("space 乙→甲", spaceRow(page, "甲"), "b2", "a1", true);
    report.switches = readings;

    // 3b (C4): when switching within the same Space to a tab whose first screen hasn't arrived yet, both tab bar and URL stay on the old tab until first screen arrives and switches with main stage.
    // The new tab's terminal keeps printing, so its first screen waits for a pause in the relayed replay (or the 1 s cap) rather than landing on the click frame.
    // The new tab joins the active Space, so the mount policy mounts it as soon as it appears: a click that comes later than the 1 s cap meets a terminal that is
    // already ready and correctly switches on the click frame (the mounted path above). To pin the waiting path regardless of load, the page clicks the tab in the
    // task that first renders it, before any of its relayed bytes can arrive, and records whether the policy already had its first screen at that moment.
    const ticker = startShell(coreRoot, socket, {
      name: "ticker",
      command: "while :; do echo tick; sleep 0.01; done",
    });
    const tabState = () =>
      page.evaluate(() =>
        [...document.querySelectorAll('[role="tablist"] [role="tab"]')]
          .filter((tab) => tab.getAttribute("aria-selected") === "true")
          .map((tab) => tab.textContent?.trim() ?? "")
          .join("|"),
      );
    // Sample every frame inside the page from the click until a few frames after the switch: the selected tab, the URL tab id,
    // and the tab panel the main stage shows. Sampling from the test process costs round trips per sample and would miss frames.
    await page.evaluate(
      ({ environment, address }) => {
        const result = new Promise<{ readyAtClick: boolean; samples: string[] }>((resolve) => {
          const sample = (readyAtClick: boolean) => {
            const start = performance.now();
            const samples: string[] = [];
            let after = 0;
            const next = () => {
              const selected = [...document.querySelectorAll('[role="tablist"] [role="tab"]')]
                .filter((item) => item.getAttribute("aria-selected") === "true")
                .map((item) => item.textContent?.trim() ?? "")
                .join("|");
              const shown = [
                ...document.querySelectorAll<HTMLElement>(".workbench-tree[data-scene-tab]"),
              ]
                .filter((tree) => !tree.hidden)
                .map((tree) => tree.dataset.sceneTab)
                .join("|");
              samples.push(`${selected}@${history.state?.tabId ?? null}@${shown}`);
              if (selected !== "甲一") after += 1;
              if (after < 5 && performance.now() - start < 5000) requestAnimationFrame(next);
              else resolve({ readyAtClick, samples });
            };
            requestAnimationFrame(next);
          };
          // Click once the tab button exists, so the click resolves against a layout that has the tab. Hidden Tabs have no panel DOM
          // (ADR-0049), so the tab button is the first sign of the new layout.
          const observer = new MutationObserver(() => {
            const tab = document.querySelector<HTMLElement>(
              '[role="tablist"] [role="tab"][data-workbench-tab="a4"]',
            );
            if (!tab) return;
            observer.disconnect();
            const hooks = Reflect.get(window, "sigoRemoteMounts") as
              | Record<string, () => { ready: string[] }>
              | undefined;
            const ready = hooks?.[environment]?.().ready ?? [];
            sample(ready.some((key) => key.endsWith(`\u0000${address}`)));
            tab.click();
          });
          observer.observe(document.body, { childList: true, subtree: true });
        });
        Reflect.set(window, "__tabWhileWaiting", result);
      },
      { environment: environmentId, address: ticker },
    );
    {
      const { version: current, value } = (await layoutRpc(socket, "doc.get")).result as {
        version: number;
        value: { spaces: { id: string; tabs: unknown[] }[] };
      };
      const spaces = value.spaces.map((item) =>
        item.id === "sa"
          ? { ...item, tabs: [...item.tabs, { id: "a4", name: "甲四", root: pane("pa5", ticker) }] }
          : item,
      );
      await layoutRpc(socket, "doc.set", { version: current, value: { ...value, spaces } });
    }
    const { readyAtClick, samples: waiting } = await page.evaluate(
      () =>
        Reflect.get(window, "__tabWhileWaiting") as Promise<{
          readyAtClick: boolean;
          samples: string[];
        }>,
    );
    report.tabWhileWaiting = waiting;
    const trace = JSON.stringify(waiting);
    // Precondition for the waiting path: the click came before the new terminal's first screen.
    expect(readyAtClick, trace).toBe(false);
    // The click frame does not switch: the first screen has not arrived yet.
    expect(waiting[0], trace).toBe("甲一@a1@a1");
    // While waiting, the tab bar, URL, and main stage all stay on A1; the tab bar and the main stage then switch on the same frame
    // (the URL follows after that paint).
    for (const entry of waiting) {
      const [selected, url, shown] = entry.split("@");
      expect(selected === "甲四", trace).toBe(shown === "a4");
      if (selected === "甲一") expect(url, trace).toBe("a1");
    }
    expect(waiting.at(-1), trace).toMatch(/^甲四@a\d@a4$/);
    await expect.poll(tabState, { timeout: 10_000 }).toBe("甲四");
    await expect.poll(() => page.evaluate(() => history.state?.tabId ?? null)).toBe("a4");
    await tabOf(page, "甲一").click();
    await expect.poll(() => shownScene(page), { timeout: 15_000 }).toBe("a1");

    const throttle = Number(process.env.SIGO_TEST_RELAY_CPU_RATE ?? 1);
    if (throttle > 1) {
      const cdp = await context.newCDPSession(page);
      await cdp.send("Emulation.setCPUThrottlingRate", { rate: throttle });
    }
    report.cpuThrottlingRate = throttle;

    // 4. Echo readings: key-down to typed char appearing on screen in A3 bash (round-trip via Relay, local Miniflare).
    await tabOf(page, "甲三").click();
    await expect
      .poll(async () => (await paneText(page, "a3"))?.trimEnd().split("\n").at(-1), {
        timeout: 30_000,
      })
      .toBe("$");
    const echo: number[] = [];
    let typed = "";
    for (const char of "echoprobe") {
      typed += char;
      const started = Date.now();
      await page.keyboard.press(char);
      await expect
        .poll(async () => (await paneText(page, "a3"))?.includes(`$ ${typed}`), {
          intervals: [2],
          timeout: 10_000,
        })
        .toBe(true);
      echo.push(Date.now() - started);
    }
    report.echoMs = { p50: quantile(echo, 0.5), p95: quantile(echo, 0.95), all: echo };

    // 5. Bandwidth cap (review B9): worker declares 2 MB/s when opening Relay tunnel and Host daemon throttles forwarding accordingly. Visit C (3 MB/s flood)
    // and return to A: C stays mounted in recently-visited (client no longer drops mounts on traffic), while current Space terminals stay mounted with normal echo.
    await spaceRow(page, "丙").click();
    await expect
      .poll(async () => has((await remoteMounts(page, environmentId))?.ready, flood), {
        timeout: 30_000,
      })
      .toBe(true);
    // Returning to A lands on the previous tab A3 (bash, without SCENES color markers): wait for its prompt to render.
    await spaceRow(page, "甲").click();
    await expect
      .poll(async () => (await paneText(page, "a3"))?.includes("$ "), { timeout: 10_000 })
      .toBe(true);
    await page.waitForTimeout(1500);
    const capped = await remoteMounts(page, environmentId);
    report.afterBudget = capped;
    expect(has(capped?.mounted, flood)).toBe(true);
    expect(has(capped?.mounted, "t7") && has(capped?.mounted, shell)).toBe(true);
    const floodEcho: number[] = [];
    typed = "";
    await page.keyboard.press("Control+U");
    for (const char of "underflood") {
      typed += char;
      const started = Date.now();
      await page.keyboard.press(char);
      await expect
        .poll(async () => (await paneText(page, "a3"))?.includes(`$ ${typed}`), {
          intervals: [2],
          timeout: 10_000,
        })
        .toBe(true);
      floodEcho.push(Date.now() - started);
    }
    report.echoUnderFloodMs = {
      p50: quantile(floodEcho, 0.5),
      p95: quantile(floodEcho, 0.95),
      all: floodEcho,
    };

    // 6. Auto-recovery after disconnect: restart Host daemon (closing the data channel); screen stays intact and shows the latest content once reconnected (TICK keeps advancing).
    await tabOf(page, "甲一").click();
    await expect.poll(() => shownScene(page)).toBe("a1");
    const tickOf = (text: string | undefined) => Number(/TICK-(\d+)/.exec(text ?? "")?.[1] ?? -1);
    const before = tickOf(await paneText(page, "a1"));
    expect(before).toBeGreaterThan(0);
    const channelWorker = page.workers().find((worker) => worker.url().includes("channel-worker"));
    if (!channelWorker) throw new Error("Terminal channel worker was not found.");
    expect((await localMounts(page)).findLast(({ address }) => address === "t7")).toEqual(
      originalMount,
    );
    const blank: number[] = [];
    report.restartBlank = blank;
    const beforeRestart = await core.probe();
    const watching = { on: true };
    const watch = (async () => {
      while (watching.on) {
        const text = await paneText(page, "a1");
        if (!text?.trim()) blank.push(Date.now());
        await page.waitForTimeout(20);
      }
    })();
    await delayReconnectReplay(channelWorker, originalMount.mountId);
    const restartAt = Date.now();
    await linked.restartHostDaemon();
    await expect
      .poll(async () => tickOf(await paneText(page, "a1")), { timeout: 60_000 })
      .toBeGreaterThan(before + 5);
    // "Latest content" means the recovered stream is live: the screen reaches the tick the probe itself reports after recovery
    // (it is not left on a replayed or backlogged screen). Comparing one canvas read with one probe read against a fixed tick count
    // only measured how long the two reads took (150 ms per tick), which grows with machine load. The probe's own counter
    // gives an ordering instead: the screen can never be ahead of it, and a live stream must catch up to it.
    const shownBefore = tickOf(await paneText(page, "a1"));
    const afterRestart = await core.probe();
    report.restartProbe = { before: beforeRestart, after: afterRestart };
    expect(afterRestart.pid).toBe(beforeRestart.pid);
    const latest = afterRestart.tick ?? 0;
    expect(shownBefore).toBeLessThanOrEqual(latest);
    const catchUpFrom = Date.now();
    await expect
      .poll(async () => tickOf(await paneText(page, "a1")), { timeout: 10_000 })
      .toBeGreaterThanOrEqual(latest);
    report.reconnectCatchUpMs = Date.now() - catchUpFrom;
    report.reconnectMs = Date.now() - restartAt;
    watching.on = false;
    await watch;
    expect(await channelWorker.evaluate(() => Reflect.get(globalThis, "sigoReplayReleased"))).toBe(
      true,
    );
    expect(blank).toEqual([]);

    // 7. Revoke: revoke this device on the computer; open data channel closes immediately and screen clears.
    const listed = runDevices(linked.env);
    const device = /^\s*([0-9a-f]{12})\s/m.exec(listed.output)?.[1];
    expect(device, listed.output).toBeTruthy();
    const commandAt = Date.now();
    const revoked = await runDevicesAsync(linked.env, "revoke", device!);
    // CLI process startup takes a few hundred ms; revoke commits before exit, so measure from exit to Host daemon push clearing the screen.
    const revokedAt = Date.now();
    expect(revoked.code, revoked.output).toBe(0);
    await expect
      .poll(async () => (await paneText(page, "a1")) ?? "", { intervals: [5], timeout: 15_000 })
      .toBe("");
    report.revokeClearMs = Date.now() - revokedAt;
    report.revokeCommandMs = revokedAt - commandAt;
    expect(await shownScene(page)).toBeUndefined();

    console.info("Relay presentation readings", JSON.stringify(report));
    writeFileSync(join(evidence, `${readingsFile}.json`), JSON.stringify(report, null, 2));
  } catch (error) {
    if (Object.keys(report).length)
      writeFileSync(
        join(evidence, `${readingsFile}.partial.json`),
        JSON.stringify(report, null, 2),
      );
    throw error;
  } finally {
    await context.close().catch(() => undefined);
    await linked?.dispose().catch(() => undefined);
    await core?.stop().catch(() => undefined);
    rmSync(root, { recursive: true, force: true });
  }
});
