// Frame scheduling and batch row sync unit tests (SIGO-324): verify clean panes skip prepare, atlas reset triggers catch-up prepare,
// background panes skip foreground surface submit, multiple dirty rows batch across FFI via applyRows, and gpuIdle is not over-called when report is false.
import { ScreenWriter, type PackedFrame } from "@sigo/terminal-vt/screen";
import { afterEach, describe, expect, test, vi } from "vitest";

import type { WebDevice, WebRenderer, WebSurface } from "#wasm";

import type { RendererBackend, RendererOverlay } from "./contract.ts";
import { renderer } from "./core.ts";
import { drawNow, markDirty, markSurfaceDirty } from "./frames.ts";
import { openScreen, pullScreen, watchScreen } from "./screen-source.ts";
import { panes, setOutlet, surfaces } from "./state.ts";
import type { Pane, Surface } from "./state.ts";

let mockSharedDevice: WebDevice | undefined;

vi.mock("./device.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./device.ts")>();
  return {
    ...actual,
    resolvedSharedDevice: () => mockSharedDevice ?? actual.resolvedSharedDevice(),
    sharedDevice: () =>
      mockSharedDevice ? Promise.resolve(mockSharedDevice) : actual.sharedDevice(),
  };
});

function makeFrame(cols: number, rows: number, lines: readonly string[]): PackedFrame {
  const cells = new Uint32Array(cols * rows * 4);
  lines.forEach((line, y) => {
    for (let x = 0; x < line.length && x < cols; x += 1) {
      cells[(y * cols + x) * 4] = line.codePointAt(x) ?? 0;
    }
  });
  const info = new Uint32Array(32);
  info[0] = cols;
  info[1] = rows;
  return {
    cols,
    rows,
    info,
    cells,
    extras: new Uint32Array(rows * 256),
    dirty: new Uint8Array(rows).fill(1),
  };
}

function fakeRenderer(options?: {
  prepareResult?: () => boolean;
  glyphsStale?: () => boolean;
  takeError?: () => string | undefined;
}) {
  const calls = {
    prepare: 0,
    setScreen: 0,
    setOverlay: 0,
    lastHistoryCols: -1,
    applyRow: 0,
    applyRows: 0,
    lastRows: [] as number[],
    lastExtrasLen: -1,
    gpuIdle: 0,
  };
  const mock = {
    setScreen() {
      calls.setScreen += 1;
    },
    setOverlay(_rows: number, cols: number) {
      calls.setOverlay += 1;
      calls.lastHistoryCols = cols;
    },
    setScroll() {},
    setMatches() {},
    setPrediction() {},
    applyRow() {
      calls.applyRow += 1;
    },
    applyRows(rows: Uint16Array, _cells: Uint32Array, extras: Uint32Array) {
      calls.applyRows += 1;
      calls.lastRows = [...rows];
      calls.lastExtrasLen = extras.length;
    },
    prepare() {
      calls.prepare += 1;
      return options?.prepareResult?.() ?? false;
    },
    glyphsStale() {
      return options?.glyphsStale?.() ?? false;
    },
    text() {
      return "";
    },
    takeError() {
      return options?.takeError?.();
    },
    gpuIdle() {
      calls.gpuIdle += 1;
      return Promise.resolve();
    },
    free() {},
  };
  return { renderer: mock as unknown as WebRenderer, calls };
}

function fakeSurfaceTarget() {
  const calls = { begin: 0, drawPane: 0, drawPaneArgs: [] as unknown[][], finish: 0 };
  const mock = {
    begin() {
      calls.begin += 1;
      return true;
    },
    drawPane(...args: unknown[]) {
      calls.drawPane += 1;
      calls.drawPaneArgs.push(args);
    },
    finish() {
      calls.finish += 1;
    },
    free() {},
  };
  return { target: mock as unknown as WebSurface, calls };
}

function makePane(id: number, surface: number, renderer: WebRenderer, report = false): Pane {
  return {
    id,
    report,
    renderer,
    placed: true,
    opened: true,
    look: undefined,
    pendingOverlay: undefined,
    overlay: undefined,
    received: 1,
    applied: 0,
    applyMs: 0,
    dirty: false,
    prepared: false,
    failed: false,
    stopBlink: undefined,
    blinkOn: true,
    screen: undefined,
    reads: [],
    surface,
    kittyImages: new Map(),
  };
}

function makeSurface(
  id: number,
  target: WebSurface,
  placementPaneIds: readonly number[],
  backend: RendererBackend = "webgpu",
): Surface {
  return {
    id,
    backend,
    target,
    pendingCanvas: undefined,
    pendingSize: undefined,
    placements: placementPaneIds.map((pane, index) => ({
      pane,
      x: index * 100,
      y: 0,
      width: 100,
      height: 100,
      originX: 0,
      originY: 0,
    })),
    chrome: [],
    icons: new Map(),
    definedIcons: new Set(),
    clearChrome: false,
    seq: 1,
    presentedSeq: 0,
    dirty: true,
    failed: false,
  };
}

const cleanupIds: { panes: number[]; surfaces: number[] } = { panes: [], surfaces: [] };

afterEach(() => {
  for (const id of cleanupIds.panes.splice(0)) panes.delete(id);
  for (const id of cleanupIds.surfaces.splice(0)) surfaces.delete(id);
  mockSharedDevice = undefined;
  setOutlet(() => {});
});

describe("单画布脏窗格调度与批量行同步（SIGO-324）", () => {
  test("pullScreen 多行脏时单次调用 applyRows 且跳过空 extras 拷贝", () => {
    const writer = new ScreenWriter(4, 3);
    writer.publish(makeFrame(4, 3, ["aaaa", "bbbb", "cccc"]), "");
    const screen = openScreen(writer.buffer);
    const { renderer, calls } = fakeRenderer();

    expect(pullScreen(screen, renderer)).toBeDefined();
    expect(calls.setScreen).toBe(1);
    expect(calls.applyRow).toBe(0);
    expect(calls.applyRows).toBe(1);
    expect(calls.lastRows).toEqual([0, 1, 2]);
    expect(calls.lastExtrasLen).toBe(0);
  });

  test("watchScreen 发现新帧标脏后暂停重复唤醒，拉屏恢复后再监听下一帧", async () => {
    const writer = new ScreenWriter(4, 2);
    const screen = openScreen(writer.buffer);
    const { renderer } = fakeRenderer();
    screen.watching = true;
    let wakes = 0;
    watchScreen(
      screen,
      () => {
        wakes += 1;
      },
      (run) => queueMicrotask(run),
    );
    // Initially ahead and unread (frame=0, applied=-1); pull once to sync to frame=0 and arm waitAsync.
    expect(pullScreen(screen, renderer)).toBeDefined();
    screen.resume?.();
    const wakesAfterInit = wakes;

    // Publish 5 consecutive frames without pulling: should wake only once to avoid thousands of idle microtasks per second during bursts.
    for (let i = 0; i < 5; i += 1) {
      writer.publish(makeFrame(4, 2, [`f${i}`, "ok"]), "");
    }
    await expect.poll(() => wakes).toBe(wakesAfterInit + 1);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(wakes).toBe(wakesAfterInit + 1);

    // After pulling and calling resume, a newly published frame must wake immediately again.
    expect(pullScreen(screen, renderer)).toBeDefined();
    screen.resume?.();
    writer.publish(makeFrame(4, 2, ["next", "ok"]), "");
    await expect.poll(() => wakes).toBe(wakesAfterInit + 2);
    screen.stopped = true;
  });

  test("单画布仅窗格 A 脏时跳过未脏窗格 B 的 prepare；图集重置时补 prepare", () => {
    let resetNext = false;
    let bStale = false;
    const aMock = fakeRenderer({
      prepareResult: () => {
        if (!resetNext) return false;
        resetNext = false;
        bStale = true;
        return true;
      },
    });
    const bMock = fakeRenderer({
      glyphsStale: () => bStale,
      prepareResult: () => {
        bStale = false;
        return false;
      },
    });
    const surfaceMock = fakeSurfaceTarget();

    const surfaceId = 9001;
    const paneAId = 9011;
    const paneBId = 9012;
    const surface = makeSurface(surfaceId, surfaceMock.target, [paneAId, paneBId]);
    const paneA = makePane(paneAId, surfaceId, aMock.renderer);
    const paneB = makePane(paneBId, surfaceId, bMock.renderer);
    surfaces.set(surfaceId, surface);
    panes.set(paneAId, paneA);
    panes.set(paneBId, paneB);
    cleanupIds.surfaces.push(surfaceId);
    cleanupIds.panes.push(paneAId, paneBId);

    // First frame: neither pane is prepared yet; prepare both once and draw both panes.
    drawNow();
    expect(aMock.calls.prepare).toBe(1);
    expect(bMock.calls.prepare).toBe(1);
    expect(surfaceMock.calls.begin).toBe(1);
    expect(surfaceMock.calls.drawPane).toBe(2);
    expect(surfaceMock.calls.finish).toBe(1);

    // Mark only A dirty: B must skip prepare, while the surface still redraws both A and B.
    markDirty(paneA);
    drawNow();
    expect(aMock.calls.prepare).toBe(2);
    expect(bMock.calls.prepare).toBe(1);
    expect(surfaceMock.calls.begin).toBe(2);
    expect(surfaceMock.calls.drawPane).toBe(4);

    // A's prepare triggers a shared atlas reset so B becomes glyphsStale: this frame must run catch-up prepare for B.
    resetNext = true;
    markDirty(paneA);
    drawNow();
    expect(aMock.calls.prepare).toBe(3);
    expect(bMock.calls.prepare).toBe(2);
  });

  test("a dirty pane off the stage is neither prepared nor redrawn", () => {
    const visibleMock = fakeRenderer();
    const hiddenMock = fakeRenderer();
    const surfaceMock = fakeSurfaceTarget();

    const surfaceId = 9002;
    const visibleId = 9021;
    const hiddenId = 9022;
    const surface = makeSurface(surfaceId, surfaceMock.target, [visibleId]);
    const visiblePane = makePane(visibleId, surfaceId, visibleMock.renderer);
    const hiddenPane = { ...makePane(hiddenId, surfaceId, hiddenMock.renderer), placed: false };
    surfaces.set(surfaceId, surface);
    panes.set(visibleId, visiblePane);
    panes.set(hiddenId, hiddenPane);
    cleanupIds.surfaces.push(surfaceId);
    cleanupIds.panes.push(visibleId, hiddenId);

    // First frame draws foreground pane.
    drawNow();
    expect(surfaceMock.calls.begin).toBe(1);
    expect(visibleMock.calls.prepare).toBe(1);
    expect(hiddenMock.calls.prepare).toBe(0);

    // Only background pane marked dirty: nothing is prepared off the stage (ADR-0049) and the single surface does not redraw.
    markDirty(hiddenPane);
    drawNow();
    expect(hiddenMock.calls.prepare).toBe(0);
    expect(visibleMock.calls.prepare).toBe(1);
    expect(surfaceMock.calls.begin).toBe(1);
    expect(surfaceMock.calls.finish).toBe(1);

    // When layout is marked dirty again, the single surface resumes redrawing.
    markSurfaceDirty(surface);
    drawNow();
    expect(surfaceMock.calls.begin).toBe(2);
  });

  test("report: false 时不调用每窗格 gpuIdle 但同步上报 takeError", () => {
    const events: unknown[] = [];
    setOutlet((event) => events.push(event));
    let injectedError: string | undefined;
    const mock = fakeRenderer({ takeError: () => injectedError });
    const surfaceMock = fakeSurfaceTarget();
    const surfaceId = 9003;
    const paneId = 9031;
    const surface = makeSurface(surfaceId, surfaceMock.target, [paneId]);
    const pane = makePane(paneId, surfaceId, mock.renderer, false);
    surfaces.set(surfaceId, surface);
    panes.set(paneId, pane);
    cleanupIds.surfaces.push(surfaceId);
    cleanupIds.panes.push(paneId);

    drawNow();
    expect(mock.calls.gpuIdle).toBe(0);

    injectedError = "validation failed";
    markDirty(pane);
    drawNow();
    expect(pane.failed).toBe(true);
    expect(events).toContainEqual(
      expect.objectContaining({
        kind: "error",
        pane: paneId,
        message: expect.stringContaining("validation failed"),
      }),
    );
    vi.restoreAllMocks();
  });

  test("无 report 帧在 gpuIdle 监视在途期间再提交尾帧时，前次完成后补查一轮不漏检尾帧异步错误", async () => {
    const events: unknown[] = [];
    setOutlet((event) => events.push(event));
    const idleResolvers: (() => void)[] = [];
    let deviceError: string | undefined;
    mockSharedDevice = {
      beginBatch() {},
      endBatch() {},
      takeError() {
        const current = deviceError;
        deviceError = undefined;
        return current;
      },
      gpuIdle() {
        return new Promise<void>((resolve) => {
          idleResolvers.push(resolve);
        });
      },
    } as unknown as WebDevice;

    const mock = fakeRenderer();
    const surfaceMock = fakeSurfaceTarget();
    const surfaceId = 9004;
    const paneId = 9041;
    const surface = makeSurface(surfaceId, surfaceMock.target, [paneId], "webgpu");
    const pane = makePane(paneId, surfaceId, mock.renderer, false);
    surfaces.set(surfaceId, surface);
    panes.set(paneId, pane);
    cleanupIds.surfaces.push(surfaceId);
    cleanupIds.panes.push(paneId);

    // Frame 1 submitted: attach first deduplicated gpuIdle watch.
    drawNow();
    expect(idleResolvers).toHaveLength(1);

    // Tail frame (frame 2) submitted while frame 1 is in flight: must not stack a second gpuIdle immediately, instead mark pending catch-up check.
    markDirty(pane);
    drawNow();
    expect(idleResolvers).toHaveLength(1);

    // Frame 1 completes cleanly; tail frame subsequently produces an async GPU error.
    idleResolvers.shift()?.();
    await expect.poll(() => idleResolvers.length).toBe(1);
    deviceError = "tail frame lost";
    idleResolvers.shift()?.();

    await expect.poll(() => pane.failed).toBe(true);
    expect(events).toContainEqual(
      expect.objectContaining({
        kind: "error",
        pane: paneId,
        message: expect.stringContaining("tail frame lost"),
      }),
    );
  });

  test("混合 WebGPU 与 WebGL2 表面下，无 report 帧不遗漏 WebGL2 窗格的 takeError()", () => {
    const events: unknown[] = [];
    setOutlet((event) => events.push(event));
    mockSharedDevice = {
      beginBatch() {},
      endBatch() {},
      takeError: () => undefined,
      gpuIdle: () => Promise.resolve(),
    } as unknown as WebDevice;

    const gpuMock = fakeRenderer();
    const glMock = fakeRenderer({ takeError: () => "gl context lost" });
    const gpuSurfaceMock = fakeSurfaceTarget();
    const glSurfaceMock = fakeSurfaceTarget();
    const gpuSurfaceId = 9005;
    const glSurfaceId = 9006;
    const gpuPaneId = 9051;
    const glPaneId = 9061;
    const gpuSurface = makeSurface(gpuSurfaceId, gpuSurfaceMock.target, [gpuPaneId], "webgpu");
    const glSurface = makeSurface(glSurfaceId, glSurfaceMock.target, [glPaneId], "webgl2");
    const gpuPane = makePane(gpuPaneId, gpuSurfaceId, gpuMock.renderer, false);
    const glPane = makePane(glPaneId, glSurfaceId, glMock.renderer, false);
    surfaces.set(gpuSurfaceId, gpuSurface);
    surfaces.set(glSurfaceId, glSurface);
    panes.set(gpuPaneId, gpuPane);
    panes.set(glPaneId, glPane);
    cleanupIds.surfaces.push(gpuSurfaceId, glSurfaceId);
    cleanupIds.panes.push(gpuPaneId, glPaneId);

    drawNow();
    expect(glPane.failed).toBe(true);
    expect(gpuPane.failed).toBe(false);
    expect(events).toContainEqual(
      expect.objectContaining({
        kind: "error",
        pane: glPaneId,
        message: expect.stringContaining("gl context lost"),
      }),
    );
  });

  test("multiple overlay messages before draw coalesce to the latest snapshot", () => {
    const rendererMock = fakeRenderer();
    const surfaceMock = fakeSurfaceTarget();
    const surfaceId = 9007;
    const paneId = 9071;
    const surface = makeSurface(surfaceId, surfaceMock.target, [paneId], "webgl2");
    const pane = makePane(paneId, surfaceId, rendererMock.renderer, false);
    surfaces.set(surfaceId, surface);
    panes.set(paneId, pane);
    cleanupIds.surfaces.push(surfaceId);
    cleanupIds.panes.push(paneId);

    const makeOverlay = (cols: number): RendererOverlay => ({
      history: { rows: 1, cols, cells: new Uint32Array(cols * 3), text: "" },
      selection: null,
      link: null,
      scrollbar: null,
      preedit: null,
    });

    renderer.pushOverlay(paneId, makeOverlay(103));
    renderer.pushOverlay(paneId, makeOverlay(104));

    drawNow();
    expect(rendererMock.calls.setOverlay).toBe(1);
    expect(rendererMock.calls.lastHistoryCols).toBe(104);
    expect(pane.pendingOverlay).toBeUndefined();
  });

  test("forwards pane scale to drawPane and defaults omitted scale to 1", () => {
    const aMock = fakeRenderer();
    const bMock = fakeRenderer();
    const surfaceMock = fakeSurfaceTarget();
    const surfaceId = 9008;
    const paneAId = 9081;
    const paneBId = 9082;
    const surface = makeSurface(surfaceId, surfaceMock.target, [paneAId, paneBId]);
    surface.placements = [
      {
        pane: paneAId,
        x: 0,
        y: 0,
        width: 200,
        height: 100,
        originX: 8,
        originY: 8,
        scale: { x: 0.5, y: 1.25 },
      },
      {
        pane: paneBId,
        x: 200,
        y: 0,
        width: 200,
        height: 100,
        originX: 8,
        originY: 8,
      },
    ];
    const paneA = makePane(paneAId, surfaceId, aMock.renderer);
    const paneB = makePane(paneBId, surfaceId, bMock.renderer);
    surfaces.set(surfaceId, surface);
    panes.set(paneAId, paneA);
    panes.set(paneBId, paneB);
    cleanupIds.surfaces.push(surfaceId);
    cleanupIds.panes.push(paneAId, paneBId);

    drawNow();
    expect(surfaceMock.calls.drawPaneArgs[0]?.slice(-3, -1)).toEqual([0.5, 1.25]);
    expect(surfaceMock.calls.drawPaneArgs[1]?.slice(-3, -1)).toEqual([1, 1]);
  });

  test("re-prepares earlier WebGPU surfaces before presenting when a later surface resets the shared atlas in the same batch", () => {
    const order: string[] = [];
    let pane1Stale = false;
    const pane1Mock = fakeRenderer({
      glyphsStale: () => pane1Stale,
      prepareResult: () => {
        order.push("prepare:pane1");
        pane1Stale = false;
        return false;
      },
    });
    let resetOnPane2 = false;
    const pane2Mock = fakeRenderer({
      prepareResult: () => {
        order.push("prepare:pane2");
        if (!resetOnPane2) return false;
        resetOnPane2 = false;
        pane1Stale = true;
        return true;
      },
    });
    const surface1Mock = fakeSurfaceTarget();
    const origBegin1 = surface1Mock.target.begin.bind(surface1Mock.target);
    surface1Mock.target.begin = () => {
      order.push("present:surface1");
      return origBegin1();
    };
    const surface2Mock = fakeSurfaceTarget();
    const origBegin2 = surface2Mock.target.begin.bind(surface2Mock.target);
    surface2Mock.target.begin = () => {
      order.push("present:surface2");
      return origBegin2();
    };

    const surface1Id = 9009;
    const surface2Id = 9010;
    const pane1Id = 9091;
    const pane2Id = 9092;
    const surface1 = makeSurface(surface1Id, surface1Mock.target, [pane1Id], "webgpu");
    const surface2 = makeSurface(surface2Id, surface2Mock.target, [pane2Id], "webgpu");
    const pane1 = makePane(pane1Id, surface1Id, pane1Mock.renderer);
    const pane2 = makePane(pane2Id, surface2Id, pane2Mock.renderer);
    surfaces.set(surface1Id, surface1);
    surfaces.set(surface2Id, surface2);
    panes.set(pane1Id, pane1);
    panes.set(pane2Id, pane2);
    cleanupIds.surfaces.push(surface1Id, surface2Id);
    cleanupIds.panes.push(pane1Id, pane2Id);

    // Initial draw prepares and presents both surfaces.
    drawNow();
    order.length = 0;

    // Next batch: surface1 has a layout change (pane1 clean) while pane2 on surface2 fills and resets the shared WebGPU atlas.
    resetOnPane2 = true;
    markSurfaceDirty(surface1);
    markDirty(pane2);
    drawNow();

    expect(pane1Stale).toBe(false);
    expect(order.indexOf("prepare:pane2")).toBeGreaterThanOrEqual(0);
    expect(order.lastIndexOf("prepare:pane1")).toBeGreaterThan(order.indexOf("prepare:pane2"));
    expect(order.indexOf("present:surface1")).toBeGreaterThan(order.lastIndexOf("prepare:pane1"));
    expect(order.indexOf("present:surface2")).toBeGreaterThan(order.lastIndexOf("prepare:pane1"));
  });
});
