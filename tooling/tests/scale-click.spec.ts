import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Locator, type Page } from "@playwright/test";

import { evidenceDir, layoutRpc, startCore } from "./core-fixture.ts";
import { startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";
import { decodePng } from "./png-pixels.ts";
import { cdpSampler, type FrameSampler } from "./window-frames.ts";

// SIGO-298: Click-latency readings at realistic scale (63 persistently mounted terminals, modeled on daily core measurements in `.scratch/sigo-282/real-core-bench`).
// Isolated core: 47 probes (one TICK every 150 ms), 8 slow-flood terminals with long history, 8 terminals reporting agent status (Inbox rows),
// spread across 6 Spaces with ~6 Tabs each (mix of single-pane and 2-3 pane splits).
// Each click records: click-task duration (pointer release to same-task completion), first-changed frame (sidebar, tab bar, main stage via CDP frames), whether sidebar and main stage update in the same frame,
// intermediate main-stage frames; on first display of a split Tab, records "Take control -> PTY reports new size" per pane (data channel queues per mount without serializing).
// Long-running, runs only when SIGO_TEST_SCALE=1; assertions match ticket acceptance criteria (SIGO-298).

test.setTimeout(600_000);

const hc = process.env.SIGO_TEST_HC;
const enabled = !!hc && process.env.SIGO_TEST_SCALE === "1";
const GPU_ARGS = [
  "--enable-unsafe-webgpu",
  ...(process.platform === "darwin" ? ["--use-angle=metal"] : []),
  "--ignore-gpu-blocklist",
  "--enable-gpu",
];
test.use({ launchOptions: { args: GPU_ARGS } });

const PROBES = 47;
const FLOODS = 8;
const AGENTS = 8;
const SPACES = ["编辑器", "服务端", "移动端", "工具链", "文档", "实验"];
/** Pane count per Tab, cycled in order. */
const TAB_SIZES = [2, 1, 3, 1, 1, 2];

type Box = { x: number; y: number; width: number; height: number };
type Image = ReturnType<typeof decodePng>;

interface Scale {
  root: string;
  core: Awaited<ReturnType<typeof startCore>>;
  local: LocalEnvironment;
  /** Layout: Space -> Tab -> pane terminal addresses. */
  spaces: { id: string; name: string; tabs: { id: string; name: string; terminals: string[] }[] }[];
  agents: string[];
}

async function startScale(): Promise<Scale> {
  const root = mkdtempSync("/tmp/hb-scale-");
  const core = await startCore(join(root, "core"), "p-0", undefined, {
    extraTerminals: Array.from({ length: PROBES - 1 }, (_, index) => `p-${index + 1}`),
    sceneMarkers: "continuous",
    floods: Array.from({ length: FLOODS }, (_, index) => ({
      name: `log-${index}`,
      history: 4000,
      // Slow output (~1 line every 2s): generates background traffic without scrolling the main stage every frame and interfering with frame-by-frame detection.
      rate: 40,
    })),
  });
  const env = { ...process.env, HC_SOCKET: core.socketPath };
  const script = join(root, "agent.py");
  writeFileSync(
    script,
    [
      "import sys, time",
      "name = sys.argv[1]",
      "sys.stdout.write('\\x1b[2J\\x1b[H' + name + ' 在等你\\r\\n')",
      "sys.stdout.write('\\x1b]7501;state=blocked:kind=question\\x1b\\\\')",
      "sys.stdout.flush()",
      "time.sleep(3600)",
    ].join("\n"),
  );
  const agents = Array.from({ length: AGENTS }, (_, index) => {
    const name = `agent-${index}`;
    const { address } = JSON.parse(
      execFileSync(
        hc!,
        ["run", "--bg", "--no-parent", "--no-notify", "--name", name, "python3", script, name],
        { env, encoding: "utf8" },
      ),
    ) as { address: string };
    return address;
  });
  const probes = ["t7", ...(core.extraAddresses ?? [])];
  // Interleave so every Space contains probes, flood terminals, and agents.
  const pool: string[] = [];
  const floods = [...core.floodAddresses];
  const waiting = [...agents];
  for (const [index, probe] of probes.entries()) {
    pool.push(probe);
    if (index % 6 === 1 && floods.length) pool.push(floods.shift()!);
    if (index % 6 === 4 && waiting.length) pool.push(waiting.shift()!);
  }
  pool.push(...floods, ...waiting);
  const spaces: Scale["spaces"] = SPACES.map((name, index) => ({
    id: `s${index}`,
    name,
    tabs: [],
  }));
  for (let cursor = 0, turn = 0; cursor < pool.length; turn++) {
    const space = spaces[turn % spaces.length]!;
    const count = TAB_SIZES[(space.tabs.length + turn) % TAB_SIZES.length]!;
    const terminals = pool.slice(cursor, cursor + count);
    cursor += count;
    space.tabs.push({ id: `${space.id}t${space.tabs.length}`, name: "", terminals });
  }
  const pane = (id: string, terminal: string) => ({ id, type: "block", content: { terminal } });
  const reply = await layoutRpc(core.socketPath, "doc.set", {
    version: 0,
    value: {
      spaces: spaces.map((space) => ({
        id: space.id,
        name: space.name,
        folder: "",
        tabs: space.tabs.map((tab) => ({
          id: tab.id,
          root:
            tab.terminals.length === 1
              ? pane(`${tab.id}p0`, tab.terminals[0]!)
              : {
                  id: `${tab.id}r`,
                  type: "row",
                  children: tab.terminals.map((terminal, index) =>
                    pane(`${tab.id}p${index}`, terminal),
                  ),
                },
        })),
      })),
    },
  });
  expect(reply.result).toEqual({ version: 1 });
  const local = await startLocalEnvironment({ root, coreSocket: core.socketPath });
  return { root, core, local, spaces, agents };
}

/** Page instrumentation: release timestamp, click-task completion timestamp, selection written to DOM, LoAF, and data-channel take/size messages. */
async function instrument(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    const releases: { at: number; taskEnd?: number }[] = [];
    w["__releases"] = releases;
    const mark = () => {
      const entry: { at: number; taskEnd?: number } = {
        at: performance.timeOrigin + performance.now(),
      };
      releases.push(entry);
      // Release, click, and synchronous React render run in the same task; when a queued MessageChannel task starts, the click task has finished.
      const channel = new MessageChannel();
      channel.port1.addEventListener("message", () => {
        entry.taskEnd = performance.timeOrigin + performance.now();
        channel.port1.close();
      });
      channel.port1.start();
      channel.port2.postMessage(0);
    };
    addEventListener("pointerup", mark, true);
    addEventListener(
      "keydown",
      (event) => {
        if (event.key === "Enter") mark();
      },
      true,
    );
    // Timestamp and rAF frame number when selection state (sidebar row, Tab, Inbox row) and Pane focus (card border) are written to DOM.
    let frame = 0;
    const count = () => {
      frame++;
      requestAnimationFrame(count);
    };
    requestAnimationFrame(count);
    const selections: [number, number][] = [];
    w["__selections"] = selections;
    new MutationObserver(() =>
      selections.push([performance.timeOrigin + performance.now(), frame]),
    ).observe(document, {
      subtree: true,
      attributes: true,
      attributeFilter: ["data-selected", "aria-selected"],
    });
    const focuses: [number, number][] = [];
    w["__focuses"] = focuses;
    new MutationObserver(() =>
      focuses.push([performance.timeOrigin + performance.now(), frame]),
    ).observe(document, { subtree: true, attributes: true, attributeFilter: ["data-focused"] });
    // Record per-frame traces of "single-terminal page / full handoff": URL entered `/terminals/`, or a preparing scene (command palette intermediate frame).
    const handoff: number[] = [];
    w["__handoff"] = handoff;
    const watch = () => {
      if (
        location.pathname.includes("/terminals/") ||
        document.querySelector("[data-preparing], [data-scene-speculative]") ||
        document.querySelectorAll(".window-scene-slot").length > 1
      )
        handoff.push(performance.timeOrigin + performance.now());
      requestAnimationFrame(watch);
    };
    requestAnimationFrame(watch);
    const loaf: { start: number; duration: number; blocking: number }[] = [];
    w["__loaf"] = loaf;
    try {
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries() as (PerformanceEntry & {
          blockingDuration: number;
        })[])
          loaf.push({
            start: performance.timeOrigin + entry.startTime,
            duration: entry.duration,
            blocking: entry.blockingDuration,
          });
      }).observe({ type: "long-animation-frame", buffered: true });
    } catch {
      // Skip on browsers without LoAF support.
    }
    const channel: { at: number; dir: string; t: string; id: number; grid?: string }[] = [];
    w["__ch"] = channel;
    const keep = new Set(["take", "size", "control"]);
    const record = (dir: string, data: unknown) => {
      if (!data || typeof data !== "object") return;
      const message = data as Record<string, unknown>;
      if (typeof message["t"] !== "string" || !keep.has(message["t"])) return;
      channel.push({
        at: performance.timeOrigin + performance.now(),
        dir,
        t: message["t"],
        id: Number(message["mountId"]),
        ...(typeof message["cols"] === "number" && {
          grid: `${message["cols"]}x${String(message["rows"])}`,
        }),
      });
    };
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (this: Worker, message: unknown, ...rest: unknown[]) {
      record(">", message);
      return (post as (...args: unknown[]) => void).call(this, message, ...rest);
    };
    const Original = Worker;
    w["Worker"] = class extends Original {
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options);
        this.addEventListener("message", (event) => record("<", event.data));
      }
    };
  });
}

interface Reading {
  scenario: string;
  target: string;
  /** Release to click-task completion (includes synchronous React render and layout effects). */
  clickTaskMs?: number | undefined;
  /** Total blocking duration of long animation frames within 400 ms after release. */
  blockingMs: number;
  /** First changed frame (relative to release): sidebar, tab bar, main stage. */
  sideMs?: number | undefined;
  tabMs?: number | undefined;
  stageMs?: number | undefined;
  /** First frame showing the final main-stage scene. */
  doneMs?: number | undefined;
  /** Sidebar (or tab bar) and main stage first changed in the same frame. */
  sameFrame: boolean;
  /** Number of Tab panels re-rendered within 900 ms after release (test-build hook `sigoPanelCommits`). */
  panelCommits: number;
  /** Release to selection / Pane focus written to DOM (in-page timing). */
  selectionMs?: number | undefined;
  focusMs?: number | undefined;
  /** Selection state and Pane focus written to DOM in the same rAF frame (undefined when focus didn't change). */
  focusSameFrame?: boolean | undefined;
  /** Frames within 1.5 s after release showing full-handoff traces (single-terminal page or preparing scene). */
  handoffFrames: number;
  url: string;
  /** Milliseconds per mount from Take control to PTY reporting that size in this click. */
  takes: { id: number; grid: string; ms: number | undefined }[];
}

function signature(image: Image, box: Box, scale: number) {
  const cell = 12;
  const out: number[] = [];
  const x0 = Math.round(box.x * scale);
  const y0 = Math.round(box.y * scale);
  const x1 = Math.min(image.width, Math.round((box.x + box.width) * scale));
  const y1 = Math.min(image.height, Math.round((box.y + box.height) * scale));
  for (let y = y0; y + cell <= y1; y += cell)
    for (let x = x0; x + cell <= x1; x += cell) {
      let sum = 0;
      for (let yy = y; yy < y + cell; yy += 3)
        for (let xx = x; xx < x + cell; xx += 3) {
          const [r, g, b] = image.at(xx, yy);
          sum += r + g + b;
        }
      out.push(sum / 48);
    }
  return out;
}
const differs = (a: number[], b: number[]) => {
  let count = 0;
  for (let index = 0; index < a.length; index++) if (Math.abs(a[index]! - b[index]!) > 6) count++;
  return count / Math.max(1, a.length);
};

async function regions(page: Page) {
  return page.evaluate(() => {
    const box = (element: Element | null) => {
      const rect = element?.getBoundingClientRect();
      return rect && { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
    };
    return {
      side: box(document.querySelector('[aria-label="Sidebar"]')),
      tabbar: box(document.querySelector('[aria-label="Tab bar"]')),
      stage: box(document.querySelector(".workspace-stage")),
    };
  });
}

async function measure(
  page: Page,
  sampler: FrameSampler,
  scenario: string,
  target: string,
  action: () => Promise<void>,
): Promise<Reading> {
  const boxes = await regions(page);
  const before = await page.evaluate(() => (Reflect.get(window, "__releases") as unknown[]).length);
  const commits = () =>
    page.evaluate(() => {
      const counts: unknown = Reflect.get(window, "sigoPanelCommits");
      return counts instanceof Map ? Object.fromEntries(counts) : {};
    }) as Promise<Record<string, number>>;
  const committedBefore = await commits();
  const frames = await sampler.sample(action, 900);
  const committedAfter = await commits();
  const panelCommits = Object.entries(committedAfter).filter(
    ([key, count]) => count !== committedBefore[key],
  ).length;
  const info = await page.evaluate((before) => {
    const w = window as unknown as Record<string, unknown>;
    const releases = w["__releases"] as { at: number; taskEnd?: number }[];
    const release = releases[before] ?? releases.at(-1)!;
    const loaf = (w["__loaf"] as { start: number; duration: number; blocking: number }[]).filter(
      (entry) => entry.start + entry.duration >= release.at && entry.start <= release.at + 400,
    );
    const channel = (
      w["__ch"] as { at: number; dir: string; t: string; id: number; grid?: string }[]
    ).filter((message) => message.at >= release.at - 5 && message.at <= release.at + 3000);
    const after = (list: [number, number][]) => list.find(([time]) => time >= release.at);
    const selection = after(w["__selections"] as [number, number][]);
    const focus = after(w["__focuses"] as [number, number][]);
    const handoff = (w["__handoff"] as number[]).filter(
      (time) => time >= release.at && time <= release.at + 1500,
    ).length;
    return {
      selection,
      focus,
      handoff,
      released: release.at,
      taskEnd: release.taskEnd,
      blocking: loaf.reduce((sum, entry) => sum + entry.blocking, 0),
      channel,
      url: location.pathname + location.search,
    };
  }, before);
  const { released } = info;
  const images = frames.map(({ png }) => decodePng(png));
  const scale = images[0] ? images[0].width / (page.viewportSize()?.width ?? 1280) : 1;
  const shift = (box: Box | undefined, fallback: Box) => {
    const value = box ?? fallback;
    return { ...value, x: value.x + sampler.offset.x, y: value.y + sampler.offset.y };
  };
  const stageBox = shift(boxes.stage, { x: 300, y: 50, width: 900, height: 700 });
  const sideBox = shift(boxes.side, { x: 0, y: 0, width: 260, height: 760 });
  const tabBox = shift(boxes.tabbar, { x: 260, y: 0, width: 940, height: 44 });
  const stage = images.map((image) => signature(image, stageBox, scale));
  const side = images.map((image) => signature(image, sideBox, scale));
  const tabs = images.map((image) => signature(image, tabBox, scale));
  const last = stage.length - 1;
  const base = Math.max(0, frames.findIndex(({ time }) => time >= released - 2) - 1);
  const firstChange = (series: number[][]) =>
    series.findIndex((value, index) => index > base && differs(value, series[base]!) > 0.003);
  const stageFirst = firstChange(stage);
  const stageDone = stage.findIndex(
    (_, index) =>
      index > base && stage.slice(index).every((value) => differs(value, stage[last]!) <= 0.02),
  );
  const sideFirst = firstChange(side);
  const tabFirst = firstChange(tabs);
  const relative = (index: number) =>
    index >= 0 && frames[index] ? Math.round((frames[index].time - released) * 10) / 10 : undefined;
  const chrome = [sideFirst, tabFirst].filter((index) => index > 0);
  const chromeFirst = chrome.length ? Math.min(...chrome) : -1;
  const takes = info.channel
    .filter((message) => message.dir === ">" && message.t === "take")
    .map((take) => {
      const size = info.channel.find(
        (message) =>
          message.dir === "<" &&
          message.t === "size" &&
          message.id === take.id &&
          message.grid === take.grid &&
          message.at >= take.at,
      );
      return {
        id: take.id,
        grid: take.grid ?? "",
        ms: size ? Math.round(size.at - take.at) : undefined,
      };
    });
  return {
    scenario,
    target,
    clickTaskMs:
      info.taskEnd === undefined ? undefined : Math.round((info.taskEnd - released) * 10) / 10,
    blockingMs: Math.round(info.blocking),
    sideMs: relative(sideFirst),
    tabMs: relative(tabFirst),
    stageMs: relative(stageFirst),
    doneMs: relative(stageDone),
    sameFrame: stageFirst > 0 && chromeFirst > 0 && stageFirst === chromeFirst,
    handoffFrames: info.handoff,
    panelCommits,
    selectionMs: info.selection && Math.round((info.selection[0] - released) * 10) / 10,
    focusMs: info.focus && Math.round((info.focus[0] - released) * 10) / 10,
    focusSameFrame: info.focus && info.selection ? info.focus[1] === info.selection[1] : undefined,
    url: info.url,
    takes,
  };
}

async function click(
  page: Page,
  sampler: FrameSampler,
  scenario: string,
  target: string,
  locator: Locator,
): Promise<Reading> {
  await locator.scrollIntoViewIfNeeded();
  const box = await locator.boundingBox();
  if (!box) throw new Error(`${target} 不可见`);
  await page.mouse.move(box.x + Math.min(40, box.width / 2), box.y + box.height / 2);
  await page.waitForTimeout(250);
  const reading = await measure(page, sampler, scenario, target, async () => {
    await page.mouse.down();
    await page.mouse.up();
  });
  await page.mouse.move(700, 740);
  await page.waitForTimeout(150);
  return reading;
}

const median = (values: readonly number[]) => {
  const sorted = values.toSorted((a, b) => a - b);
  return sorted.length ? sorted[Math.floor((sorted.length - 1) / 2)]! : undefined;
};

function summarize(readings: readonly Reading[]) {
  const groups = new Map<string, Reading[]>();
  for (const reading of readings)
    groups.set(reading.scenario, [...(groups.get(reading.scenario) ?? []), reading]);
  return [...groups].map(([scenario, group]) => {
    const numbers = (pick: (reading: Reading) => number | undefined) =>
      group.map(pick).filter((value): value is number => value !== undefined);
    const firsts = numbers((reading) =>
      reading.stageMs === undefined && reading.sideMs === undefined
        ? undefined
        : Math.min(
            reading.stageMs ?? Infinity,
            reading.sideMs ?? Infinity,
            reading.tabMs ?? Infinity,
          ),
    );
    return {
      scenario,
      n: group.length,
      clickTaskMedian: median(numbers((reading) => reading.clickTaskMs)),
      clickTaskMax: Math.max(...numbers((reading) => reading.clickTaskMs)),
      firstChangeMedian: median(firsts),
      stageMedian: median(numbers((reading) => reading.stageMs)),
      doneMedian: median(numbers((reading) => reading.doneMs)),
      sameFrame: `${group.filter((reading) => reading.sameFrame).length}/${group.length}`,
      focusSameFrame: `${group.filter((reading) => reading.focusSameFrame).length}/${group.filter((reading) => reading.focusSameFrame !== undefined).length}`,
      handoffFrames: group.reduce((sum, reading) => sum + reading.handoffFrames, 0),
      blockingMedian: median(numbers((reading) => reading.blockingMs)),
      panelCommitsMax: Math.max(...group.map((reading) => reading.panelCommits)),
    };
  });
}

test("真实规模（63 个常挂终端）：Inbox / Space / Tab / 命令面板点击读数，分屏接管不串行", async ({
  page,
}) => {
  test.skip(!enabled, "需要 SIGO_TEST_HC 与 SIGO_TEST_SCALE=1（耗时读数）");
  const scale = await startScale();
  const label = process.env.SIGO_TEST_SCALE_LABEL ?? "run";
  try {
    await instrument(page);
    await page.setViewportSize({ width: 1280, height: 860 });
    await scale.local.signIn(page);
    await page.goto(scale.local.href);
    const spaceRow = (name: string) =>
      page
        .locator('[data-slot="sidebar-spaces"] [data-slot="space-row"]')
        .filter({ hasText: name });
    await spaceRow(SPACES[0]!).click();
    await expect
      .poll(() => page.locator("canvas[data-surface-pane]").count(), { timeout: 60_000 })
      .toBeGreaterThanOrEqual(60);
    await expect(page.locator('[data-slot="inbox-row"]')).toHaveCount(AGENTS, { timeout: 30_000 });
    // Settling period: history finished streaming, background mounts steady.
    await page.waitForTimeout(15_000);
    const sampler = cdpSampler(page);
    const readings: Reading[] = [];
    const tabOf = (index: number) =>
      page.getByRole("region", { name: "Tab bar" }).getByRole("tab").nth(index);

    // 1) First display of split Tab: duration per Pane for Take control + RESIZE to PTY reporting new size (queued per mount, not serialized).
    for (const space of scale.spaces.slice(3)) {
      await spaceRow(space.name).click();
      await page.waitForTimeout(600);
      const split = space.tabs.findIndex((tab, index) => index > 0 && tab.terminals.length === 3);
      if (split < 0) continue;
      readings.push(await click(page, sampler, "split-take", `${space.id}/${split}`, tabOf(split)));
      await page.waitForTimeout(600);
    }

    // 2) Inbox (two rounds per row), Space (two rounds), Tab (one pass across two Spaces).
    const inboxRows = page.locator('[data-slot="inbox-row"]');
    for (let round = 0; round < 2; round++)
      for (let index = 0; index < AGENTS; index++)
        readings.push(await click(page, sampler, "inbox", `inbox#${index}`, inboxRows.nth(index)));
    // Diagnostic: record a performance trace (with V8 sampling) for Inbox clicks when SIGO_TEST_SCALE_TRACE=1.
    if (process.env.SIGO_TEST_SCALE_TRACE === "1") {
      const browser = page.context().browser()!;
      await browser.startTracing(page, {
        path: join(process.env.SIGO_EVIDENCE_DIR ?? scale.root, `trace-${label}.json`),
        categories: [
          "devtools.timeline",
          "disabled-by-default-devtools.timeline",
          "v8.execute",
          "disabled-by-default-v8.cpu_profiler",
          "blink.user_timing",
          "toplevel",
        ],
      });
      for (let index = 0; index < 4; index++) {
        await inboxRows.nth(index).click();
        await page.waitForTimeout(400);
      }
      await browser.stopTracing();
    }
    for (let round = 0; round < 2; round++)
      for (const name of SPACES)
        readings.push(await click(page, sampler, "space", name, spaceRow(name)));
    for (const name of SPACES.slice(0, 2)) {
      await spaceRow(name).click();
      await page.waitForTimeout(500);
      const count = await page.getByRole("region", { name: "Tab bar" }).getByRole("tab").count();
      for (let index = count - 1; index >= 0; index--)
        readings.push(await click(page, sampler, "tab", `${name}#${index}`, tabOf(index)));
    }

    // 3) Switch Pane within the same Tab: focus another Pane in the agent's split Tab first, then click its Inbox row.
    for (const agent of scale.agents) {
      const space = scale.spaces.find(({ tabs }) =>
        tabs.some(({ terminals }) => terminals.length > 1 && terminals.includes(agent)),
      );
      const tabIndex = space?.tabs.findIndex(({ terminals }) => terminals.includes(agent)) ?? -1;
      const tab = space?.tabs[tabIndex];
      if (!space || !tab) continue;
      await spaceRow(space.name).click();
      await page.waitForTimeout(300);
      await tabOf(tabIndex).click();
      await page.waitForTimeout(300);
      const other = tab.terminals.findIndex((terminal) => terminal !== agent);
      await page
        .locator(`[data-scene-tab="${tab.id}"] [data-layout-pane="${tab.id}p${other}"]`)
        .click({ position: { x: 40, y: 12 } });
      await page.waitForTimeout(400);
      const row = page
        .locator(`[data-slot="inbox-row"]`)
        .filter({ hasText: `agent-${scale.agents.indexOf(agent)}` });
      readings.push(await click(page, sampler, "inbox-same-tab", agent, row));
    }

    // 4) Select a terminal in another Space via command palette.
    for (const query of ["p-20", "log-5", "p-33", "p-9"]) {
      await page
        .getByRole("complementary", { name: "Sidebar" })
        .getByRole("button", { name: "Jump to terminal or Space" })
        .click();
      const palette = page.getByRole("dialog", { name: "Command palette" });
      const input = palette.getByPlaceholder("Search terminals, Spaces, or commands");
      await input.fill(query);
      await page.waitForTimeout(400);
      const option = palette.getByRole("option", { name: new RegExp(`^${query}`) }).first();
      await option.hover();
      readings.push(
        await measure(page, sampler, "palette", query, async () => {
          await input.press("Enter");
        }),
      );
      await page.waitForTimeout(600);
    }

    const summary = summarize(readings);
    const dir = process.env.SIGO_EVIDENCE_DIR ?? evidenceDir("SIGO-298");
    writeFileSync(
      join(dir, `scale-click-${label}.json`),
      JSON.stringify({ label, summary, readings }, null, 1),
    );
    console.log(`SIGO-298 规模点击（${label}）`);
    console.table(summary);
    for (const reading of readings.filter(({ scenario }) => scenario === "split-take"))
      console.log("split-take", reading.target, JSON.stringify(reading.takes));
    if (process.env.SIGO_TEST_SCALE_ASSERT === "1") {
      const inbox = summary.find(({ scenario }) => scenario === "inbox");
      expect(inbox?.firstChangeMedian).toBeLessThanOrEqual(42);
      // Exclude clicks on the already-selected item where the screen does not change.
      for (const reading of readings.filter(
        ({ scenario, stageMs, sideMs, tabMs }) =>
          ["inbox", "space", "tab"].includes(scenario) &&
          [stageMs, sideMs, tabMs].some((value) => value !== undefined),
      ))
        expect(reading.sameFrame, `${reading.scenario} ${reading.target} 同帧`).toBe(true);
      // Same-Tab Pane switch: Inbox row stays under cursor (hover fill indistinguishable from selected fill), so verify focus and selection share the same frame via DOM write frame numbers.
      for (const reading of readings.filter(({ scenario }) => scenario === "inbox-same-tab"))
        expect(reading.focusSameFrame, `${reading.target} 焦点与选中同帧`).toBe(true);
      for (const reading of readings.filter(({ scenario }) => scenario === "palette")) {
        expect(reading.url, `${reading.target} 就地呈现`).not.toContain("/terminals/");
        expect(reading.handoffFrames, `${reading.target} 中间帧`).toBe(0);
      }
    }
  } finally {
    await scale.local.dispose();
    try {
      await scale.core.stop();
    } finally {
      rmSync(scale.root, { recursive: true, force: true });
    }
  }
});
