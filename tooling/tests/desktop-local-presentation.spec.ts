import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type ElectronApplication, type Page } from "@playwright/test";

import { evidenceDir, layoutRpc, startCore } from "./core-fixture.ts";
import { launchDesktop } from "./desktop-fixture.ts";
import { runHostDaemon } from "./host-daemon-fixture.ts";

// SIGO-289 (ADR-0028): Desktop workbench uses the new local VT path. Window is cross-origin isolated; the terminal data channel is held directly by the page's worker:
// when desktop hosts Host daemon, a MessagePort handed off via the main process connects straight to managed Host daemon; when CLI runs Host daemon first, the worker connects directly to its loopback
// WebSocket (handshake cookie supplied by the main process). The main process never forwards terminal bytes, and there is no Terminal Host process (removed in SIGO-295).
// Real isolated core: bytes and PTY dimensions trust only the probe; screen content is verified via renderer screenText.

const hc = process.env.SIGO_TEST_HC;

let root: string | undefined;
let app: ElectronApplication | undefined;
let cli: ReturnType<typeof runHostDaemon> | undefined;
let core: Awaited<ReturnType<typeof startCore>> | undefined;

test.afterEach(async () => {
  await app?.close();
  await cli?.stop();
  await core?.stop();
  if (root) rmSync(root, { recursive: true, force: true });
  app = undefined;
  cli = undefined;
  core = undefined;
  root = undefined;
});

/** Utility process names started by the main process (managed Host daemon, Terminal Host). */
function utilities(electron: ElectronApplication) {
  return electron.evaluate(({ app: electronApp }) =>
    electronApp
      .getAppMetrics()
      .filter((metric) => metric.type === "Utility")
      .map((metric) => metric.name ?? ""),
  );
}

/** Place the probe terminal under `$XDG_RUNTIME_DIR/herdr-core/` scanned by both desktop and CLI, start a second right terminal, and lay out two side-by-side panes. */
async function prepareCore() {
  root = mkdtempSync("/tmp/hbdl-");
  mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
  const socket = join(root, "herdr-core", "default.sock");
  core = await startCore(join(root, "core"), "lvt-left", socket, { extraTerminals: ["lvt-right"] });
  const [right] = core.extraAddresses;
  if (!right) throw new Error("没有第二个终端。");
  const leaf = (id: string, terminal: string) => ({ id, type: "block", content: { terminal } });
  expect(
    (
      await layoutRpc(socket, "doc.set", {
        version: 0,
        value: {
          spaces: [
            {
              id: "space",
              name: "本地呈现",
              folder: "",
              tabs: [
                {
                  id: "tab",
                  name: "分屏",
                  root: {
                    id: "row",
                    type: "row",
                    children: [leaf("left", "t7"), leaf("right", right)],
                  },
                },
              ],
            },
          ],
        },
      })
    ).result,
  ).toEqual({ version: 1 });
  return root;
}

/** Launch desktop and record which data-channel link kind the main process returns to the page (port or loopback URL). */
async function launchWorkbench(directory: string) {
  app = await launchDesktop(directory);
  const window = await app.firstWindow({ timeout: 10_000 });
  await window.evaluate(() => {
    const links: string[] = [];
    Reflect.set(globalThis, "__recordLinks", links);
    globalThis.addEventListener("message", (event: MessageEvent) => {
      const data: unknown = event.data;
      if (
        typeof data === "object" &&
        data !== null &&
        "sigo" in data &&
        data.sigo === "terminal-records-link" &&
        "link" in data
      )
        links.push(`${(data.link as { kind: string }).kind}:${event.ports.length}`);
    });
  });
  return { electron: app, window };
}

/** Open the split-pane tab (sidebar Space -> tab). */
async function openSplit(window: Page) {
  await window.getByRole("button", { name: "本地呈现" }).first().click();
  await expect(window.getByRole("region", { name: "Terminal screen" })).toHaveCount(2, {
    timeout: 20_000,
  });
}

/** Text rendered by the renderer for the pane at index. */
function paneText(window: Page, index: number) {
  return window.evaluate(async (at) => {
    const host = Reflect.get(window, "sigoTerminalScreen") as
      | { screenText(element: Element): Promise<string | undefined> }
      | undefined;
    const canvas = document.querySelectorAll('[data-slot="pane-card"] .terminal-viewport canvas')[
      at
    ];
    return (canvas && (await host?.screenText(canvas))?.replaceAll("\n", "")) ?? "";
  }, index);
}

/** Core rows/cols displayed on the pane at index. */
async function paneGrid(window: Page, index: number): Promise<[number, number] | undefined> {
  const label = await window
    .locator('[data-slot="pane-card"] [data-slot="pane-grid"]')
    .nth(index)
    .getAttribute("aria-label");
  const [, cols, rows] = /^(\d+) columns, (\d+) rows$/.exec(label ?? "") ?? [];
  return cols && rows ? [Number(cols), Number(rows)] : undefined;
}

/** Press one key and wait until `expected` is drawn in the left pane, returning ms (key is synthesized in-page; echo verified via rendered screenText). */
function echoLatency(window: Page, key: string, expected: string) {
  return window.evaluate(
    async ([key, expected]) => {
      const host = Reflect.get(window, "sigoTerminalScreen") as {
        screenText(element: Element): Promise<string | undefined>;
      };
      const canvas = document.querySelector('[data-slot="pane-card"] .terminal-viewport canvas');
      const input = document.activeElement;
      if (!canvas || !(input instanceof HTMLElement)) throw new Error("终端没有焦点");
      const init = { key, code: `Key${key.toUpperCase()}`, bubbles: true, cancelable: true };
      const begin = performance.now();
      input.dispatchEvent(new KeyboardEvent("keydown", init));
      input.dispatchEvent(new KeyboardEvent("keyup", init));
      for (;;) {
        const text = await host.screenText(canvas);
        if (text?.replaceAll("\n", "").includes(expected)) return performance.now() - begin;
        if (performance.now() - begin > 5000) throw new Error(`回显没出现：${expected}`);
        await new Promise((resolve) => requestAnimationFrame(resolve));
      }
    },
    [key, expected] as const,
  );
}

function percentile(values: readonly number[], p: number) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)] ?? NaN;
}

/**
 * Shared checks: cross-origin isolated, main process spawns no Host, both panes' screens and PTY dimensions match, input reaches left probe in order and echoes on screen;
 * returns key-to-echo latency readings.
 */
async function verifyWorkbench(electron: ElectronApplication, window: Page) {
  const hostRequests: string[] = [];
  window.on("request", (request) => {
    const path = URL.parse(request.url())?.pathname ?? "";
    if (/^\/api\/(terminal\/(screen|events|input|control)|observe)/.test(path))
      hostRequests.push(path);
  });
  expect(await window.evaluate(() => crossOriginIsolated)).toBe(true);
  await openSplit(window);
  await expect.poll(() => paneText(window, 0), { timeout: 20_000 }).toContain("KEYS[]");
  await expect.poll(() => paneText(window, 1), { timeout: 20_000 }).toContain("KEYS[]");

  // Opening takes control at this pane's dimensions (ADR-0016): each pane's PTY dimensions match its displayed grid without sending any keys.
  const probes = [() => core!.probe(), () => core!.probeExtra!(0)];
  for (const [index, probe] of probes.entries()) {
    await expect
      .poll(async () => (await probe()).grid.join() === (await paneGrid(window, index))?.join(), {
        timeout: 20_000,
      })
      .toBe(true);
    expect((await probe()).keys).toBe("");
  }

  // Input: click left pane; letters, Enter, and Ctrl+C reach probe in order and echo on screen.
  await window.getByRole("region", { name: "Terminal screen" }).first().press("Enter");
  await window.keyboard.type("ab");
  await window.keyboard.press("Enter");
  await window.keyboard.press("Control+c");
  await expect.poll(async () => (await core!.probe()).keys).toBe("61620d03");
  await expect.poll(() => paneText(window, 0)).toContain("KEYS[61620d03]");
  expect((await core!.probeExtra!(0)).keys).toBe("");

  let keys = "61620d03";
  const samples: number[] = [];
  for (let index = 0; index < 23; index++) {
    const letter = "abcdefghij"[index % 10] as string;
    keys += letter.charCodeAt(0).toString(16);
    const ms = await echoLatency(window, letter, `KEYS[${keys}`);
    // First 3 iterations are warmup.
    if (index >= 3) samples.push(ms);
  }
  await expect.poll(async () => (await core!.probe()).keys).toBe(keys);

  // Main process spawns no Terminal Host, and page hits no Host screen/observe/input endpoints: terminal bytes flow only on the data channel.
  expect(await utilities(electron)).not.toContain("Sigo Terminal Host");
  expect(hostRequests).toEqual([]);
  return {
    p50: percentile(samples, 0.5),
    p95: percentile(samples, 0.95),
    n: samples.length,
    samples,
  };
}

test("desktop managed Host daemon: window is cross-origin isolated, data channel reaches Host daemon over MessagePort, and split panes render and type accurately @desktop", async () => {
  test.skip(
    process.env.SIGO_TEST_DESKTOP !== "1",
    "Requires a graphical session able to run Electron.",
  );
  test.skip(!hc, "Requires SIGO_TEST_HC for real PTY bytes and dimensions.");
  test.setTimeout(120_000);
  const directory = await prepareCore();
  const { electron, window } = await launchWorkbench(directory);
  await expect.poll(() => utilities(electron), { timeout: 15_000 }).toContain("Sigo Host daemon");
  const reading = await verifyWorkbench(electron, window);
  // Main process returns a port (managed), not a loopback URL.
  expect(await window.evaluate(() => Reflect.get(window, "__recordLinks"))).toEqual(["port:1"]);
  await window.screenshot({ path: join(evidenceDir("SIGO-289"), "hosted-split.png") });
  writeFileSync(
    join(evidenceDir("SIGO-289"), "hosted-latency.json"),
    JSON.stringify(reading, null, 2),
  );
  console.log("SIGO-289 托管（MessagePort）按键到回显", JSON.stringify(reading));
});

test("CLI Host daemon running first: desktop skips hosting, data channel worker connects over loopback WebSocket, and split panes render and type accurately @desktop", async () => {
  test.skip(
    process.env.SIGO_TEST_DESKTOP !== "1",
    "Requires a graphical session able to run Electron.",
  );
  test.skip(!hc, "Requires SIGO_TEST_HC for real PTY bytes and dimensions.");
  test.setTimeout(120_000);
  const directory = await prepareCore();
  cli = runHostDaemon({
    PATH: process.env.PATH,
    HOME: directory,
    XDG_RUNTIME_DIR: directory,
    XDG_CONFIG_HOME: directory,
    XDG_STATE_HOME: directory,
    XDG_DATA_HOME: directory,
    XDG_CACHE_HOME: directory,
    SIGO_STATE_DIR: join(directory, "state"),
    SIGO_PORT: "0",
  });
  await cli.origin;
  const { electron, window } = await launchWorkbench(directory);
  const reading = await verifyWorkbench(electron, window);
  expect(await utilities(electron)).not.toContain("Sigo Host daemon");
  expect(await window.evaluate(() => Reflect.get(window, "__recordLinks"))).toEqual([
    "websocket:0",
  ]);
  await window.screenshot({ path: join(evidenceDir("SIGO-289"), "loopback-split.png") });
  writeFileSync(
    join(evidenceDir("SIGO-289"), "loopback-latency.json"),
    JSON.stringify(reading, null, 2),
  );
  console.log(
    "SIGO-289 CLI Host daemon input-to-echo over loopback WebSocket",
    JSON.stringify(reading),
  );
});
