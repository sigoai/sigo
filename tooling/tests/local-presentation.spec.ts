import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import {
  captureScreen,
  evidenceDir,
  readProbe,
  seedSinglePaneSpace,
  startCore,
} from "./core-fixture.ts";
import { startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";
import { requirePerfLane } from "./perf-lane.ts";

// SIGO-285 Tracer (ADR-0028): One pane on the local loopback page uses the local presentation path --
// the data channel worker owns the WebSocket directly, core bytes feed into wasm libghostty-vt,
// the renderer reads the screen SAB directly, and input is encoded on the main thread per SAB mode and written to the data channel.
// Real isolated core: on-screen text is verified via the Rust renderer (screenText); bytes and PTY dimensions trust only probe.py.

test.setTimeout(180_000);

const hc = process.env.SIGO_TEST_HC;

/** Record WebSockets created on the main thread and any cross-origin isolation violations seen by the page. */
async function preparePage(page: Page) {
  await page.addInitScript(() => {
    const opened: string[] = [];
    Reflect.set(window, "__mainSockets", opened);
    const Native = window.WebSocket;
    window.WebSocket = class extends Native {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols);
        opened.push(String(url));
      }
    };
  });
  const problems: string[] = [];
  page.on("requestfailed", (request) => {
    const reason = request.failure()?.errorText ?? "";
    // Ignore client-aborted fetches during route transitions (e.g. /api/bots); COEP/CORP blocks report ERR_BLOCKED_BY_RESPONSE*.
    if (reason === "net::ERR_ABORTED") return;
    problems.push(`${request.url()} ${reason}`);
  });
  page.on("console", (message) => {
    if (/Cross-Origin-Embedder-Policy|COEP|blocked/i.test(message.text()))
      problems.push(message.text());
  });
  return problems;
}

/** Core cols and rows shown in the Pane header. */
async function paneGrid(page: Page): Promise<[number, number] | undefined> {
  const label = await page.locator('[data-slot="pane-grid"]').first().getAttribute("aria-label");
  const [, cols, rows] = /^(\d+) columns, (\d+) rows$/.exec(label ?? "") ?? [];
  return cols && rows ? [Number(cols), Number(rows)] : undefined;
}

async function openTerminal(local: LocalEnvironment, page: Page, name: string) {
  await local.signIn(page);
  await page.goto(local.href);
  const started = Date.now();
  await page.getByRole("link", { name }).click();
  return started;
}

/** Press a key once in the page (dispatched to the single input element), wait for `expected` in Rust renderer text, and return elapsed ms. */
function echoLatency(page: Page, key: string, expected: string) {
  return page.evaluate(
    async ([key, expected]) => {
      const host = Reflect.get(window, "sigoTerminalScreen") as {
        screenText(element: Element): Promise<string | undefined>;
      };
      const canvas = document.querySelector(".terminal-viewport canvas");
      const input = document.activeElement;
      if (!canvas || !(input instanceof HTMLElement)) throw new Error("终端没有焦点");
      const begin = performance.now();
      input.dispatchEvent(
        new KeyboardEvent("keydown", {
          key,
          code: `Key${key.toUpperCase()}`,
          bubbles: true,
          cancelable: true,
        }),
      );
      input.dispatchEvent(
        new KeyboardEvent("keyup", {
          key,
          code: `Key${key.toUpperCase()}`,
          bubbles: true,
          cancelable: true,
        }),
      );
      for (;;) {
        const text = await host.screenText(canvas);
        // The probe line wraps when long: strip newlines before matching.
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

test("本机回环页面的一个窗格走本地 VT：画面与 PTY 行列一致，按键、粘贴、输入法确认按序送达，主线程不持有数据通道", async ({
  page,
}) => {
  test.skip(!hc, "需要 SIGO_TEST_HC：PTY 字节与尺寸要真实 core");
  const root = mkdtempSync("/tmp/hb-lvt-");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let local: LocalEnvironment | undefined;
  try {
    core = await startCore(join(root, "core"), "local-vt");
    await seedSinglePaneSpace(core.socketPath);
    const monitor = core.monitor;
    if (!monitor) throw new Error("需要真实 core 的探针。");
    local = await startLocalEnvironment({ root, coreSocket: core.socketPath });
    expect(new URL(local.origin).hostname).toBe("127.0.0.1");
    const problems = await preparePage(page);
    const screen = await captureScreen(page);
    const hostChannels: string[] = [];
    page.on("request", (request) => {
      if (/\/api\/terminal\/(screen|events)/.test(new URL(request.url()).pathname))
        hostChannels.push(request.url());
    });
    const original = (await readProbe(monitor)).grid;
    await openTerminal(local, page, "local-vt");
    await expect.poll(screen).toContain("KEYS[]");

    // Cross-origin isolation: page is crossOriginIsolated and no resources are blocked by COEP.
    expect(await page.evaluate(() => crossOriginIsolated)).toBe(true);
    // Terminal data channel is owned by the worker: main-thread WebSockets are limited to the
    // local protocol/inbox loopback channel; the page spawns channel and parser workers.
    expect(
      await page.evaluate(() =>
        (Reflect.get(window, "__mainSockets") as string[]).filter((url) => {
          const parsed = new URL(url);
          return parsed.pathname !== "/api/channel/local";
        }),
      ),
    ).toEqual([]);
    expect(hostChannels).toEqual([]);
    expect(
      page
        .workers()
        .map((worker) => worker.url())
        .join(" "),
    ).toMatch(/channel-worker/);

    // PTY cols/rows match the Pane (opened with Take control at this Pane's size, ADR-0016) without sending any keys.
    // The Pane badge reports core's cols/rows; read both in the same poll and verify it left core's original size (proving this Pane took control).
    await expect
      .poll(async () => {
        const probe = (await readProbe(monitor)).grid;
        return { probe, pane: await paneGrid(page), resized: probe.join() !== original.join() };
      })
      .toEqual(expect.objectContaining({ resized: true }));
    await expect
      .poll(async () => (await readProbe(monitor)).grid.join() === (await paneGrid(page))?.join())
      .toBe(true);
    expect((await readProbe(monitor)).keys).toBe("");

    // Key presses (letters, Enter, Ctrl+C), paste, and IME composition commit: bytes reach the PTY in order.
    const output = page.getByRole("region", { name: "Terminal screen" });
    await output.press("Enter");
    await page.keyboard.type("ab");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Control+c");
    await expect.poll(async () => (await readProbe(monitor)).keys).toBe("61620d03");
    await page.evaluate((text) => {
      const data = new DataTransfer();
      data.setData("text/plain", text);
      document.activeElement?.dispatchEvent(
        new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
      );
    }, "粘");
    await expect.poll(async () => (await readProbe(monitor)).keys).toBe("61620d03e7b298");
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.imeSetComposition", {
      text: "nihao",
      selectionStart: 5,
      selectionEnd: 5,
    });
    const candidateEnter = { key: "Enter", code: "Enter", windowsVirtualKeyCode: 229 };
    await cdp.send("Input.dispatchKeyEvent", { ...candidateEnter, type: "rawKeyDown" });
    await cdp.send("Input.insertText", { text: "你好" });
    await cdp.send("Input.dispatchKeyEvent", { ...candidateEnter, type: "keyUp" });
    // The Enter key selecting the candidate does not enter the Terminal; only the committed text does, followed by echoed screen text (renderer reads SAB).
    await expect
      .poll(async () => (await readProbe(monitor)).keys)
      .toBe("61620d03e7b298e4bda0e5a5bd");
    await expect.poll(screen).toContain("KEYS[61620d03e7b298e4bda0e5a5bd]");
    expect((await readProbe(monitor)).grid).toEqual(await paneGrid(page));
    expect(problems).toEqual([]);
  } finally {
    await local?.dispose();
    try {
      await core?.stop();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test("体验读数（不设门槛）：点开到首屏、按键到回显 p50/p95、另一终端刷屏时的回显 @perf", async ({
  browser,
}) => {
  requirePerfLane(true);
  test.skip(!hc, "需要 SIGO_TEST_HC：回显要真实 PTY 往返");
  const root = mkdtempSync("/tmp/hb-lvt-perf-");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let local: LocalEnvironment | undefined;
  // Create untraced browser contexts so Playwright tracing neither skews latency readings nor overflows trace.zip under the 25 MB/s flood.
  const sampledContext = await browser.newContext({ reducedMotion: "reduce" });
  const page = await sampledContext.newPage();
  const flood = await browser.newPage();
  try {
    core = await startCore(join(root, "core"), "local-vt-perf", undefined, {
      floods: [{ name: "flood", history: 2000, rate: 25 * 1024 * 1024 }],
    });
    local = await startLocalEnvironment({ root, coreSocket: core.socketPath });
    await preparePage(page);
    const screen = await captureScreen(page);
    const started = await openTerminal(local, page, "local-vt-perf");
    await expect.poll(screen, { intervals: [5] }).toContain("KEYS[]");
    const firstScreenMs = Date.now() - started;
    await page.getByRole("region", { name: "Terminal screen" }).press("Enter");

    // The probe appends every received byte cumulatively: concatenate expected values across rounds.
    let keys = "";
    async function sample(count: number, offset: number) {
      const values: number[] = [];
      for (let index = 0; index < count; index++) {
        const letter = "abcdefghij"[(index + offset) % 10] as string;
        keys += letter.charCodeAt(0).toString(16);
        values.push(await echoLatency(page, letter, `KEYS[${keys}`));
      }
      return values;
    }
    // Warm up first (the first keypress includes a take-control round trip) before sampling.
    await sample(3, 0);
    const idle = await sample(40, 3);

    // Open the flooding Terminal on another page (same Host daemon, same core; 25 MB/s target rate), then sample on this page.
    await preparePage(flood);
    await local.signIn(flood);
    await flood.goto(local.href);
    await flood.getByRole("link", { name: "flood" }).click();
    await flood.waitForTimeout(1500);
    const flooded = await sample(40, 43);

    const reading = {
      firstScreenMs,
      idle: { p50: percentile(idle, 0.5), p95: percentile(idle, 0.95), n: idle.length },
      floodOtherPage: {
        p50: percentile(flooded, 0.5),
        p95: percentile(flooded, 0.95),
        n: flooded.length,
      },
    };
    writeFileSync(
      join(evidenceDir("SIGO-285"), "latency.json"),
      JSON.stringify({ ...reading, idleSamples: idle, floodSamples: flooded }, null, 2),
    );
    console.log("SIGO-285 体验读数", JSON.stringify(reading));
    expect(idle.length).toBe(40);
  } finally {
    await flood.close();
    await sampledContext.close();
    await local?.dispose();
    try {
      await core?.stop();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});
