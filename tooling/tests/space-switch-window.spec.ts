import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { cpus, loadavg, release } from "node:os";
import { join } from "node:path";

import { expect, test, type ElectronApplication, type Page } from "@playwright/test";

import { incompleteCapture, startWindowCapture } from "../bench/space-switch/window-capture.ts";
import { requireScreenText } from "./canvas-probes.ts";
import { cleanUp, evidenceDir, layoutRpc, startCore } from "./core-fixture.ts";
import { launchDesktop } from "./desktop-fixture.ts";
import { fourPaneRegions, fourPaneSpace } from "./four-pane-scene.ts";
import { classifyWorkbench } from "./space-switch-frames.ts";
import { watchSwitch, summarize, type Stamp } from "./space-switch-timing.ts";

// Bound the page's absolute millisecond clock using the measurement process's CDP send and receive timestamps.
async function rendererClock(page: Page) {
  const probes = [];
  for (let i = 0; i < 7; i++) {
    const begin = process.hrtime.bigint();
    const stamp = await page.evaluate(() => performance.timeOrigin + performance.now());
    const end = process.hrtime.bigint();
    // Convert to microseconds first before bigint so epoch nanoseconds do not exceed Number's safe integer range.
    const ns = BigInt(Math.round(stamp * 1000)) * 1000n;
    probes.push({
      low: String(ns - end - 1000n),
      high: String(ns - begin + 1000n),
      rtt: Number(end - begin),
      send: String(begin),
      receive: String(end),
      rendererMs: stamp,
    });
  }
  return probes.toSorted((a, b) => a.rtt - b.rtt);
}

test("四窗格实验路径的窗口呈现和输入时点 @desktop", async () => {
  const binary = process.env.SIGO_TEST_WINDOW_CAPTURE;
  test.skip(
    !binary || !process.env.SIGO_TEST_HC || process.env.SIGO_TEST_DESKTOP !== "1",
    "需要只采本窗口的 macOS helper 和真实隔离 core",
  );
  const mode = process.env.SIGO_TEST_WINDOW_MODE ?? "test";
  if (mode !== "production" && mode !== "test") throw new Error("未知的窗口采样构建模式。");
  const production = mode === "production";
  const roundSize = production ? 10 : 20;
  test.setTimeout(240_000);
  const out = mkdtempSync(join(evidenceDir("SIGO-215"), "window-"));
  const root = mkdtempSync("/tmp/sigo-sc-window-");
  mkdirSync(join(root, "herdr-core"));
  const socket = join(root, "herdr-core", "default.sock");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let app: ElectronApplication | undefined;
  let sampler: ReturnType<typeof startWindowCapture> | undefined;
  const save = (name: string, value: unknown) =>
    writeFileSync(join(out, name), JSON.stringify(value, null, 2));
  try {
    const names = ["aaaa", "bbbb"].flatMap((p) => [1, 2, 3, 4].map((i) => p + "-" + i));
    core = await startCore(join(root, "core"), names[0]!, socket, {
      extraTerminals: names.slice(1),
      sceneMarkers: true,
    });
    const addresses = ["t7", ...core.extraAddresses];
    const { version } = (await layoutRpc(socket, "doc.get")).result;
    await layoutRpc(socket, "doc.set", {
      version,
      value: {
        spaces: [
          fourPaneSpace("AAAA", addresses.slice(0, 4)),
          fourPaneSpace("BBBB", addresses.slice(4)),
        ],
      },
    });
    app = await launchDesktop(root, undefined, { env: { HC_SOCKET: socket } });
    const page = await app.firstWindow();
    await page.addInitScript(watchSwitch);
    if (production) {
      await app.evaluate(({ BrowserWindow, screen }, requested) => {
        const display = screen
          .getAllDisplays()
          .find(
            ({ id, displayFrequency, workArea }) =>
              (!requested || String(id) === requested) &&
              displayFrequency > 59 &&
              displayFrequency < 61 &&
              workArea.width >= 1200 &&
              workArea.height >= 800,
          );
        if (!display) throw new Error("没有符合窗口尺寸的 60 Hz 显示器。请先运行预检。");
        const { x, y, width, height } = display.workArea;
        BrowserWindow.getAllWindows()[0]?.setBounds({
          x: x + Math.floor((width - 1200) / 2),
          y: y + Math.floor((height - 800) / 2),
          width: 1200,
          height: 800,
        });
      }, process.env.SIGO_TEST_WINDOW_DISPLAY_ID ?? "");
    }
    await page.reload();
    const geometry = () =>
      app!.evaluate(({ BrowserWindow, screen }) => {
        const windows = BrowserWindow.getAllWindows();
        if (windows.length !== 1) throw Error("需要唯一隔离窗口");
        const w = windows[0]!;
        const bounds = w.getBounds(),
          display = screen.getDisplayMatching(bounds);
        return {
          pid: process.pid,
          source: w.getMediaSourceId(),
          bounds,
          content: w.getContentBounds(),
          zoom: w.webContents.getZoomFactor(),
          display: {
            id: display.id,
            bounds: display.bounds,
            scale: display.scaleFactor,
            refresh: display.displayFrequency,
          },
        };
      });
    const visual = await geometry();
    const match = /^window:(\d+):\d+$/.exec(visual.source);
    expect(visual.pid).toBe(app.process().pid);
    if (!match) throw new Error("Electron 未返回原生窗口号");
    const env = await page.evaluate(() => ({
      width: innerWidth,
      height: innerHeight,
      dpr: devicePixelRatio,
      reduce: matchMedia("(prefers-reduced-motion: reduce)").matches,
      engine: navigator.userAgent,
    }));
    expect([
      visual.content.x,
      visual.content.y,
      visual.content.width,
      visual.content.height,
      visual.zoom,
    ]).toEqual([visual.bounds.x, visual.bounds.y, env.width, env.height, 1]);
    if (production) {
      await expect(page.getByRole("listitem").filter({ hasText: "KEYS[" })).toHaveCount(4);
      expect(
        await page.evaluate(() => {
          const host: unknown = Reflect.get(window, "sigoTerminalScreen");
          return (
            !!host &&
            typeof host === "object" &&
            typeof Reflect.get(host, "screenText") === "function"
          );
        }),
      ).toBe(false);
    } else {
      await requireScreenText(page);
      await page.waitForFunction(async () => {
        const host = Reflect.get(window, "sigoTerminalScreen") as {
          screenText(el: Element): Promise<string>;
        };
        const canvases = [
          ...document.querySelectorAll(
            '.workspace-tree[data-scene-space="AAAA"]:not([hidden]) .terminal-viewport canvas',
          ),
        ];
        return (
          canvases.length === 4 &&
          (await Promise.all(canvases.map((c) => host.screenText(c)))).every((s) =>
            s.includes("KEYS["),
          )
        );
      });
    }

    const cdp = await page.context().newCDPSession(page);
    const targetID = (await cdp.send("Target.getTargetInfo")).targetInfo.targetId;
    save("environment.json", {
      mode,
      socket,
      visual,
      env,
      targetID,
      cpu: cpus()[0]?.model,
      os: release(),
      load: loadavg(),
    });
    sampler = startWindowCapture(binary!, visual.pid, Number(match[1]), out);
    await sampler.ready();
    const startSync = await sampler.synchronize();
    const startRenderer = await rendererClock(page);
    const actions = [];
    // Separate first switch to B and return to A; remaining switches are two consecutive rounds in the same isolated window.
    for (let index = 0; index < 2 + 2 * roundSize; index++) {
      const target = index % 2 ? "AAAA" : "BBBB";
      expect(await geometry()).toEqual(visual);
      const row = page.locator(`[data-slot=space-row][data-space-id="${target}"]`);
      await row.focus();
      await page.waitForTimeout(150);
      const readyBeforeInput = await page.evaluate((id) => {
        (Reflect.get(window, "switchStamps") as Stamp[]).length = 0;
        return !!document.querySelector(
          `[data-scene-space="${CSS.escape(id)}"][hidden] .terminal-viewport canvas`,
        );
      }, target);
      const key = {
        key: "Enter",
        code: "Enter",
        windowsVirtualKeyCode: 13,
        nativeVirtualKeyCode: 36,
      };
      const send = process.hrtime.bigint();
      await cdp.send("Input.dispatchKeyEvent", {
        ...key,
        type: "keyDown",
        text: "\r",
        unmodifiedText: "\r",
      });
      const downAck = process.hrtime.bigint();
      await cdp.send("Input.dispatchKeyEvent", { ...key, type: "keyUp" });
      if (production) {
        await expect(row).toHaveAttribute("aria-pressed", "true", { timeout: 15_000 });
        const panel = page.locator(`[data-scene-space="${target}"]:not([hidden])`);
        await expect(panel.getByRole("region", { name: "Terminal screen" })).toHaveCount(4);
      } else {
        await page
          .waitForFunction(
            (id) =>
              (Reflect.get(window, "switchStamps") as Stamp[]).some(
                (s) => s.target === id && s.phase === "interactive",
              ),
            target,
            { timeout: 15000 },
          )
          .catch(async (error: unknown) => {
            save("未交接.json", {
              index,
              target,
              stages: await page.evaluate(() => Reflect.get(window, "switchStamps")),
              body: await page.locator("body").innerText(),
            });
            throw error;
          });
      }
      await page.waitForTimeout(180);
      const stages = await page.evaluate(() => Reflect.get(window, "switchStamps") as Stamp[]);
      expect(stages.filter((s) => s.phase === "click").map((s) => s.trusted)).toEqual([true]);
      if (!production) {
        const published = stages.filter((s) => s.phase === "published");
        expect(published.map((s) => s.target)).toEqual([target]);
        expect(
          await page.evaluate(
            () =>
              document.activeElement?.closest<HTMLElement>(".workspace-tree")?.dataset.sceneSpace,
          ),
        ).toBe(target);
      }
      actions.push({
        index,
        target,
        readyBeforeInput,
        send: String(send),
        downAck: String(downAck),
        end: String(process.hrtime.bigint()),
        stages,
      });
      save("actions.json", actions);
    }
    const regions = await fourPaneRegions(page);
    save("regions.json", regions);
    const endSync = await sampler.synchronize();
    const endRenderer = await rendererClock(page);
    const frames = sampler.frames;
    await sampler.stop();
    sampler = undefined;
    expect(await geometry()).toEqual(visual);
    save("clock.json", { startSync, endSync, startRenderer, endRenderer });
    const offsets = [startRenderer[0]!, endRenderer[0]!];
    const rendererLo = offsets.map((o) => BigInt(o.low)).reduce((a, b) => (a < b ? a : b));
    const rendererHi = offsets.map((o) => BigInt(o.high)).reduce((a, b) => (a > b ? a : b));
    const lo = Math.min(startSync[0]!.low, endSync[0]!.low),
      hi = Math.max(startSync[0]!.high, endSync[0]!.high);
    const time = (stamp: string, offset: number) => BigInt(stamp) + BigInt(offset);
    const inWindow = (stamp: string, begin: bigint, end: bigint) =>
      BigInt(stamp) >= begin && BigInt(stamp) <= end;
    const complete = frames.flatMap((f) =>
      f.file && f.displayNs
        ? [{ file: f.file, at: f.displayNs, width: f.width, height: f.height }]
        : [],
    );
    expect(complete.every((f) => f.width === env.width && f.height === env.height)).toBe(true);
    const template = (before: string) =>
      readFileSync(join(out, complete.findLast((f) => BigInt(f.at) < time(before, lo))!.file));
    const classify = classifyWorkbench(
      template(actions[0]!.send),
      template(actions[1]!.send),
      regions,
      [],
    );
    const labeled = complete.map((f) => ({
      at: f.at,
      file: f.file,
      labels: classify(readFileSync(join(out, f.file))),
    }));
    save("frames.json", labeled);
    const gaps = complete
      .slice(1)
      .map((f, i) => Number(BigInt(f.at) - BigInt(complete[i]!.at)) / 1e6);
    const samples = actions.map((action) => {
      const begin = time(action.send, lo),
        end = time(action.end, hi);
      const wanted = action.target === "AAAA" ? "旧" : "目标";
      const states = labeled
        .filter((f) => inWindow(f.at, begin, end))
        .map((f) => ({
          at: f.at,
          file: f.file,
          scene: [...new Set(Object.values(f.labels))].join("+"),
        }));
      const preceding = labeled.findLast((f) => BigInt(f.at) < begin);
      const baseline = preceding ? [...new Set(Object.values(preceding.labels))].join("+") : null;
      const found = states.find((s) => s.scene === wanted);
      const bad = frames.filter(
        (f) => inWindow(f.displayNs ?? f.callbackNs, begin, end) && incompleteCapture(f),
      );
      const feedback = labeled.find(
        (f) => inWindow(f.at, begin, end) && f.labels["目标侧栏背景"] === wanted,
      );
      const click = action.stages.find((s) => s.phase === "click")!;
      const point = (phase: string) => action.stages.find((s) => s.phase === phase)!.at - click.at;
      const fromSend = (phase: string) => {
        const ms = action.stages.find((s) => s.phase === phase)!.at;
        const ns = BigInt(Math.round(ms * 1000)) * 1000n - BigInt(action.send);
        return { low: Number(ns - rendererHi) / 1e6, high: Number(ns - rendererLo) / 1e6 };
      };
      const old = states.findLast((s) => s.scene === (wanted === "旧" ? "目标" : "旧"));
      return Object.assign(
        {
          index: action.index,
          target: action.target,
          readyBeforeInput: action.readyBeforeInput,
          feedbackFromSend: feedback ? Number(BigInt(feedback.at) - begin) / 1e6 : null,
          states,
          baseline,
          bad,
          regressed:
            found !== undefined &&
            states.slice(states.indexOf(found)).some((s) => s.scene !== wanted),
          latency: found
            ? {
                low: Number(BigInt(found.at) - time(action.send, hi)) / 1e6,
                high: Number(BigInt(found.at) - begin) / 1e6,
              }
            : null,
          lastOldAfterSend: old ? Number(BigInt(old.at) - begin) / 1e6 : null,
        },
        production
          ? {}
          : {
              interactiveFromSend: fromSend("interactive"),
              liveFromSend: fromSend("live"),
              interactiveAfterClick: point("interactive"),
              liveAfterClick: point("live"),
            },
      );
    });
    save("samples.json", samples);
    const rounds = [samples.slice(2, 2 + roundSize), samples.slice(2 + roundSize)].map((group) =>
      Object.assign(
        {
          count: group.length,
          missing: group.filter((s) => !s.latency).length,
          invalid: group.filter((s) => s.bad.length > 0).length,
          mixed: group.filter((s) => s.states.some((f) => f.scene !== "旧" && f.scene !== "目标"))
            .length,
          regressed: group.filter((s) => s.regressed).length,
          presented: summarize(group.flatMap((s) => (s.bad.length ? [] : (s.latency?.high ?? [])))),
          prepared: group.filter((s) => s.readyBeforeInput).length,
          feedback: summarize(
            group.flatMap((s) => (s.bad.length ? [] : (s.feedbackFromSend ?? []))),
          ),
          withinOneRefresh: group.filter(
            (s) =>
              s.bad.length === 0 && s.latency && s.latency.high <= 1000 / visual.display.refresh,
          ).length,
          feedbackWithinOneRefresh: group.filter(
            (s) =>
              s.bad.length === 0 &&
              s.feedbackFromSend !== null &&
              s.feedbackFromSend <= 1000 / visual.display.refresh,
          ).length,
        },
        production
          ? {}
          : {
              interactive: summarize(group.flatMap((s) => s.interactiveAfterClick ?? [])),
              live: summarize(group.flatMap((s) => s.liveAfterClick ?? [])),
              interactiveFromSend: summarize(
                group.flatMap((s) => s.interactiveFromSend?.high ?? []),
              ),
              liveFromSend: summarize(group.flatMap((s) => s.liveFromSend?.high ?? [])),
            },
      ),
    );
    save("summary.json", {
      rounds,
      cold: samples[0]?.readyBeforeInput ? null : samples[0],
      firstSwitch: samples[0],
      completeGapMs: summarize(gaps),
      systemDropped: null,
      clockUncertaintyMs: (hi - lo) / 1e6,
      rendererClockUncertaintyMs: Number(rendererHi - rendererLo) / 1e6,
      loadAfter: loadavg(),
    });
    console.info("窗口采样", out, rounds);
    // Cold switch must transition directly from complete old scene to complete target; warm-switch speed must not mask intermediate frames in the first handoff.
    for (const sample of samples) {
      expect.soft(sample.baseline).toBe(sample.target === "AAAA" ? "目标" : "旧");
    }
    for (const sample of samples.slice(0, 2)) {
      expect.soft(sample.bad).toEqual([]);
      expect.soft(sample.latency).not.toBeNull();
      expect.soft(sample.regressed).toBe(false);
      expect
        .soft(
          sample.states.filter((f) => f.scene !== "旧" && f.scene !== "目标").map((f) => f.file),
        )
        .toEqual([]);
    }
    for (const round of rounds) {
      expect.soft(round.count).toBe(roundSize);
      expect.soft(round.missing).toBe(0);
      expect.soft(round.regressed).toBe(0);
      expect.soft(round.mixed).toBe(0);
      expect.soft(round.invalid).toBe(0);
      if (production) {
        expect.soft(round.prepared).toBe(roundSize);
        expect.soft(round.feedback.count).toBe(roundSize);
        expect.soft(round.feedback.p95).toBeLessThanOrEqual(2000 / 60);
      }
      expect.soft(round.presented.p95).toBeLessThanOrEqual(production ? 2000 / 60 : 50);
    }
  } finally {
    await cleanUp(
      () => sampler?.stop(),
      () => app?.close(),
      () => core?.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});
