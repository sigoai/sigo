import type { LayoutNode } from "@sigo/layout/contract";
import type {
  PaneChrome,
  SurfaceLayout,
  TerminalRenderer,
  TerminalRendererSurface,
} from "@sigo/terminal-renderer/client";
import { afterEach, describe, expect, test, vi } from "vitest";

import { setSkipAnimationsInTests } from "../../ui/motion/testing.ts";
import { CanvasStage, tabKey } from "./canvas-stage.ts";
import type { Rect } from "./pane-layout.ts";

// Stage tab key (SIGO-282 review A9): structured Space + Tab pair; the same pair always returns the same key (usable as Map key or effect dependency),
// and reading Space does not rely on string parsing.
describe("tabKey", () => {
  test("returns the same key object for the same Space and Tab pair", () => {
    const key = tabKey("space-1", "tab-1");
    expect(tabKey("space-1", "tab-1")).toBe(key);
    expect(key).toEqual({ space: "space-1", tab: "tab-1" });
  });

  test("separates distinct pairs even when IDs contain delimiter characters", () => {
    expect(tabKey("a", "b,c")).not.toBe(tabKey("a,b", "c"));
    expect(tabKey('["a"', '"b"]')).not.toBe(tabKey("a", "b"));
    expect(tabKey("a", "b")).not.toBe(tabKey("b", "a"));
  });
});

function stubBox(
  element: HTMLElement,
  rect: { left?: number; top?: number; width: number; height: number },
  client?: { width?: number; height?: number },
) {
  const left = rect.left ?? 0;
  const top = rect.top ?? 0;
  vi.spyOn(element, "getBoundingClientRect").mockImplementation(
    () => new DOMRect(left, top, rect.width, rect.height),
  );
  Object.defineProperties(element, {
    clientWidth: { value: client?.width ?? rect.width, configurable: true },
    clientHeight: { value: client?.height ?? rect.height, configurable: true },
  });
}

function createMockRenderer(): TerminalRenderer {
  return {
    attach: vi.fn(),
    configure: vi.fn(),
    overlay: vi.fn(),
    attachScreen: vi.fn(),
    putKittyImage: vi.fn(),
    status: Promise.resolve({ kind: "ready" }),
    whenRendered: () => Promise.reject(new Error("unused in unit test")),
    readText: () => Promise.resolve(""),
    observePresented: () => () => undefined,
    noteInput: vi.fn(),
    dispose: vi.fn(),
  };
}

const SHELL_ICON: PaneChrome["icon"] = {
  vector: { key: "shell", viewBox: [0, 0, 24, 24], layers: [] },
  tone: "muted",
};

/** Title bar content as a card publishes it (shell mark, idle). */
function paneChrome(title: string): PaneChrome {
  return {
    focused: true,
    title,
    icon: SHELL_ICON,
    status: "idle",
    muted: false,
    menu: true,
  };
}

function createMockSurface(defaultRenderer: TerminalRenderer) {
  const frames: SurfaceLayout[] = [];
  const parkedHistory: boolean[] = [];
  const tokens: unknown[] = [];
  let parked = false;
  let seq = 0;
  const surface: TerminalRendererSurface = {
    attach: vi.fn(),
    setParked: (next) => {
      parked = next;
      parkedHistory.push(next);
    },
    createRenderer: () => defaultRenderer,
    setChromeTokens: (next) => tokens.push(next),
    layout: (frame) => {
      frames.push(frame);
      seq += 1;
      return seq;
    },
    whenPresented: () => Promise.resolve({ seq, drawMs: 0 }),
    dispose: vi.fn(),
  };
  return {
    surface,
    frames,
    tokens,
    parkedHistory,
    isParked: () => parked,
  };
}

function createCardTree(options: {
  space: string;
  tab: string;
  pane: string;
  radius: string;
  cardKind?: "pane-card" | "terminal-view";
  chrome?: string;
  hidden?: boolean;
  leafSize?: { width: number; height: number };
  viewportBox?: { left?: number; top?: number; width: number; height: number };
  viewportClient?: { width?: number; height?: number };
}) {
  const tree = document.createElement("div");
  tree.dataset.sceneSpace = options.space;
  tree.dataset.sceneTab = options.tab;
  if (options.hidden) tree.hidden = true;
  const leaf = document.createElement("div");
  leaf.dataset.layoutPane = options.pane;
  if (options.leafSize) stubBox(leaf, options.leafSize);
  const card = document.createElement(options.cardKind === "terminal-view" ? "div" : "section");
  if (options.cardKind === "terminal-view") card.className = "terminal-view";
  else card.dataset.slot = "pane-card";
  if (options.chrome !== undefined) card.dataset.paneChrome = options.chrome;
  card.style.borderRadius = options.radius;
  const viewport = document.createElement("div");
  viewport.className = "terminal-viewport";
  stubBox(viewport, options.viewportBox ?? { width: 0, height: 0 }, options.viewportClient);
  card.append(viewport);
  leaf.append(card);
  tree.append(leaf);
  return { tree, leaf, card, viewport };
}

function createStageFixture(initialWidth: number, height: number) {
  let stageWidth = initialWidth;
  const host = document.createElement("div");
  vi.spyOn(host, "getBoundingClientRect").mockImplementation(
    () => new DOMRect(0, 0, stageWidth, height),
  );
  const { tree, leaf, viewport } = createCardTree({
    space: "space-1",
    tab: "tab-1",
    pane: "pane-1",
    radius: "0px",
    leafSize: { width: initialWidth, height },
    viewportBox: { width: initialWidth, height },
  });
  host.append(tree);
  document.body.append(host);

  const renderer = createMockRenderer();
  const { surface, frames } = createMockSurface(renderer);

  const stage = new CanvasStage(host, surface);
  const root: LayoutNode = { type: "block", id: "pane-1", content: { terminal: "term-1" } };
  const key = tabKey("space-1", "tab-1");
  stage.setTab(key, { element: tree, root, expanded: undefined, presented: true });
  stage.registerLeaf(key, "pane-1", leaf);

  return {
    stage,
    renderer,
    viewport,
    frames,
    setWidth(next: number) {
      stageWidth = next;
    },
  };
}

describe("CanvasStage corner radius", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.innerHTML = "";
  });

  test("forwards only flush card corners as pane radius and caches card style across relayouts", () => {
    const host = document.createElement("div");
    stubBox(host, { width: 800, height: 600 });
    const { tree, leaf, card, viewport } = createCardTree({
      space: "space-1",
      tab: "tab-1",
      pane: "pane-1",
      radius: "16px",
      leafSize: { width: 788, height: 588 },
      viewportBox: { left: 0, top: 32, width: 788, height: 556 },
    });
    host.append(tree);
    document.body.append(host);

    const renderer = createMockRenderer();
    const { surface, frames } = createMockSurface(renderer);
    const stage = new CanvasStage(host, surface);
    const key = tabKey("space-1", "tab-1");
    stage.setTab(key, {
      element: tree,
      root: { type: "block", id: "pane-1", content: { terminal: "term-1" } },
      expanded: undefined,
      presented: true,
    });
    stage.registerLeaf(key, "pane-1", leaf);

    const styleSpy = vi.spyOn(window, "getComputedStyle");
    stage.registerPane({
      renderer,
      viewport,
      cell: () => ({ width: 10, height: 20 }),
      onGrid: vi.fn(),
    });

    expect(frames.at(-1)?.panes[0]?.radius).toEqual({ tl: 0, tr: 0, br: 16, bl: 16 });
    expect(styleSpy.mock.calls.filter(([el]) => el === card)).toHaveLength(1);

    // Repeated relayout frames (e.g. sidebar animation / divider drag) must not re-read computed style on the card.
    stage.relayout();
    stage.relayout();
    expect(styleSpy.mock.calls.filter(([el]) => el === card)).toHaveLength(1);

    stage.dispose();
  });

  test("zeroes bottom corners when a footer is present and right corner when a scrollbar gutter exists", () => {
    const host = document.createElement("div");
    stubBox(host, { width: 800, height: 600 });
    const { tree, leaf, viewport } = createCardTree({
      space: "space-1",
      tab: "tab-1",
      pane: "pane-1",
      radius: "16px",
      leafSize: { width: 788, height: 588 },
      viewportBox: { left: 0, top: 32, width: 788, height: 556 },
      viewportClient: { width: 776, height: 556 },
    });
    host.append(tree);
    document.body.append(host);

    const renderer = createMockRenderer();
    const { surface, frames } = createMockSurface(renderer);
    const stage = new CanvasStage(host, surface);
    const key = tabKey("space-1", "tab-1");
    stage.setTab(key, {
      element: tree,
      root: { type: "block", id: "pane-1", content: { terminal: "term-1" } },
      expanded: undefined,
      presented: true,
    });
    stage.registerLeaf(key, "pane-1", leaf);
    stage.registerPane({
      renderer,
      viewport,
      cell: () => ({ width: 10, height: 20 }),
      onGrid: vi.fn(),
    });
    expect(frames.at(-1)?.panes[0]?.radius).toEqual({ tl: 0, tr: 0, br: 0, bl: 16 });

    // Footer appears below viewport (36px bottom inset): both bottom corners drop to square.
    stubBox(viewport, { left: 0, top: 32, width: 788, height: 520 }, { width: 788, height: 520 });
    stage.relayout();
    expect(frames.at(-1)?.panes[0]?.radius).toBeUndefined();

    stage.dispose();
  });

  test("reads corner radius from standalone .terminal-view cards when no PaneCard wrapper exists", () => {
    const host = document.createElement("div");
    stubBox(host, { width: 800, height: 600 });
    const { tree, leaf, viewport } = createCardTree({
      space: "terminal-peek",
      tab: "term-1",
      pane: "terminal-peek",
      cardKind: "terminal-view",
      radius: "12px",
      leafSize: { width: 788, height: 588 },
      viewportBox: { left: 0, top: 44, width: 788, height: 544 },
    });
    host.append(tree);
    document.body.append(host);

    const renderer = createMockRenderer();
    const { surface, frames } = createMockSurface(renderer);
    const stage = new CanvasStage(host, surface);
    const key = tabKey("terminal-peek", "term-1");
    stage.setTab(key, {
      element: tree,
      root: { type: "block", id: "terminal-peek", content: { terminal: "term-1" } },
      expanded: undefined,
      presented: true,
    });
    stage.registerLeaf(key, "terminal-peek", leaf);
    stage.registerPane({
      renderer,
      viewport,
      cell: () => ({ width: 10, height: 20 }),
      onGrid: vi.fn(),
    });
    expect(frames.at(-1)?.panes[0]?.radius).toEqual({ tl: 0, tr: 0, br: 12, bl: 12 });

    stage.dispose();
  });

  test("borrows matching chrome radius synchronously on first present of never-shown background tabs", () => {
    const host = document.createElement("div");
    stubBox(host, { width: 800, height: 600 });

    const plainVisible = createCardTree({
      space: "space-1",
      tab: "tab-1",
      pane: "pane-1",
      chrome: "",
      radius: "16px",
      leafSize: { width: 788, height: 588 },
      viewportBox: { left: 0, top: 32, width: 788, height: 556 },
    });
    const barredVisible = createCardTree({
      space: "space-1",
      tab: "tab-bar",
      pane: "pane-bar",
      chrome: "attention",
      radius: "16px",
      leafSize: { width: 788, height: 588 },
      viewportBox: { left: 0, top: 32, width: 788, height: 520 },
    });
    const plainHidden = createCardTree({
      space: "space-2",
      tab: "tab-2",
      pane: "pane-2",
      chrome: "",
      radius: "16px",
      hidden: true,
    });
    const barredHidden = createCardTree({
      space: "space-3",
      tab: "tab-3",
      pane: "pane-3",
      chrome: "attention",
      radius: "16px",
      hidden: true,
    });

    host.append(plainVisible.tree, barredVisible.tree, plainHidden.tree, barredHidden.tree);
    document.body.append(host);

    const rendererPlainA = createMockRenderer();
    const rendererBarA = createMockRenderer();
    const rendererPlainB = createMockRenderer();
    const rendererBarB = createMockRenderer();
    const { surface, frames } = createMockSurface(rendererPlainA);

    const stage = new CanvasStage(host, surface);
    const keyPlainA = tabKey("space-1", "tab-1");
    const keyBarA = tabKey("space-1", "tab-bar");
    const keyPlainB = tabKey("space-2", "tab-2");
    const keyBarB = tabKey("space-3", "tab-3");
    const register = (
      key: ReturnType<typeof tabKey>,
      item: ReturnType<typeof createCardTree>,
      pane: string,
      renderer: TerminalRenderer,
      presented: boolean,
      cell: { width: number; height: number },
    ) => {
      stage.setTab(key, {
        element: item.tree,
        root: { type: "block", id: pane, content: { terminal: pane } },
        expanded: undefined,
        presented,
      });
      stage.registerLeaf(key, pane, item.leaf);
      stage.registerPane({ renderer, viewport: item.viewport, cell: () => cell, onGrid: vi.fn() });
    };

    register(keyPlainA, plainVisible, "pane-1", rendererPlainA, true, { width: 10, height: 20 });
    register(keyBarA, barredVisible, "pane-bar", rendererBarA, false, { width: 10, height: 20 });
    register(keyPlainB, plainHidden, "pane-2", rendererPlainB, false, { width: 0, height: 0 });
    register(keyBarB, barredHidden, "pane-3", rendererBarB, false, { width: 0, height: 0 });

    frames.length = 0;
    stage.present(keyPlainB);
    expect(frames).toHaveLength(1);
    expect(frames[0]?.panes[0]?.renderer).toBe(rendererPlainB);
    expect(frames[0]?.panes[0]?.radius).toEqual({ tl: 0, tr: 0, br: 16, bl: 16 });

    frames.length = 0;
    stage.present(keyBarB);
    expect(frames).toHaveLength(1);
    expect(frames[0]?.panes[0]?.renderer).toBe(rendererBarB);
    expect(frames[0]?.panes[0]?.radius).toBeUndefined();

    stage.dispose();
  });
});

describe("CanvasStage.predictGrid", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  test("predicts a not-yet-registered pane's grid from layout so its screen buffer is sized to fit (ADR-0049)", () => {
    const host = document.createElement("div");
    stubBox(host, { width: 800, height: 600 });
    const visible = createCardTree({
      space: "space-1",
      tab: "tab-1",
      pane: "pane-1",
      chrome: "",
      radius: "16px",
      leafSize: { width: 788, height: 588 },
      viewportBox: { left: 0, top: 32, width: 788, height: 556 },
    });
    const hidden = createCardTree({
      space: "space-2",
      tab: "tab-2",
      pane: "pane-2",
      chrome: "",
      radius: "16px",
      hidden: true,
    });
    host.append(visible.tree, hidden.tree);
    document.body.append(host);
    const renderer = createMockRenderer();
    const { surface } = createMockSurface(renderer);
    const stage = new CanvasStage(host, surface);
    const visibleKey = tabKey("space-1", "tab-1");
    const hiddenKey = tabKey("space-2", "tab-2");
    expect(stage.predictGrid(hidden.viewport)).toBeUndefined();
    stage.setTab(visibleKey, {
      element: visible.tree,
      root: { type: "block", id: "pane-1", content: { terminal: "pane-1" } },
      expanded: undefined,
      presented: true,
    });
    stage.registerLeaf(visibleKey, "pane-1", visible.leaf);
    const onGrid = vi.fn();
    stage.registerPane({
      renderer,
      viewport: visible.viewport,
      cell: () => ({ width: 10, height: 20 }),
      onGrid,
    });
    stage.setTab(hiddenKey, {
      element: hidden.tree,
      root: { type: "block", id: "pane-2", content: { terminal: "pane-2" } },
      expanded: undefined,
      presented: false,
    });
    stage.registerLeaf(hiddenKey, "pane-2", hidden.leaf);
    // Same stage, same single-pane tree, same chrome: the prediction matches the grid the visible pane was laid out at.
    expect(onGrid).toHaveBeenCalled();
    expect(stage.predictGrid(hidden.viewport)).toEqual(onGrid.mock.lastCall?.[0]);
    stage.dispose();
  });
});

describe("CanvasStage.setGridDeferred", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.innerHTML = "";
  });

  test("keeps updating surface layout while deferred and flushes one final onGrid when resumed", () => {
    const { stage, renderer, viewport, frames, setWidth } = createStageFixture(800, 600);
    const grids: Array<{ cols: number; rows: number }> = [];
    const presizes: Array<{ cols: number; rows: number }> = [];
    stage.registerPane({
      renderer,
      viewport,
      cell: () => ({ width: 10, height: 20 }),
      onGrid: (grid) => grids.push(grid),
      presize: (grid) => {
        presizes.push(grid);
        return Promise.resolve();
      },
    });
    expect(grids.at(-1)).toEqual({ cols: 77, rows: 28 });
    grids.length = 0;
    frames.length = 0;

    stage.setGridDeferred(true);
    setWidth(900);
    stage.relayout();
    setWidth(1000);
    stage.relayout();
    setWidth(1064);
    stage.relayout();

    expect(frames.map((frame) => frame.width)).toEqual([900, 1000, 1064]);
    expect(grids).toEqual([]);
    expect(presizes).toEqual([]);

    stage.setGridDeferred(false);
    expect(grids).toEqual([{ cols: 103, rows: 28 }]);

    stage.dispose();
  });
});

function createTwoPaneFixture(width: number, height: number) {
  const host = document.createElement("div");
  stubBox(host, { width, height });

  const tree = document.createElement("div");
  tree.dataset.sceneSpace = "space-1";
  tree.dataset.sceneTab = "tab-1";
  host.append(tree);
  document.body.append(host);

  const makePane = (id: string) => {
    const leaf = document.createElement("div");
    leaf.dataset.layoutPane = id;
    stubBox(leaf, { width: 390, height: height - 12 });
    const card = document.createElement("section");
    card.dataset.slot = "pane-card";
    card.style.borderRadius = "0px";
    const header = document.createElement("header");
    header.dataset.slot = "pane-card-head";
    stubBox(header, { left: 0, top: 0, width: 390, height: 32 });
    const viewport = document.createElement("div");
    viewport.className = "terminal-viewport";
    stubBox(viewport, { left: 0, top: 32, width: 390, height: height - 44 });
    card.append(header, viewport);
    leaf.append(card);
    tree.append(leaf);
    const renderer = createMockRenderer();
    const grids: Array<{ cols: number; rows: number }> = [];
    const presizes: Array<{ cols: number; rows: number }> = [];
    return { id, leaf, header, viewport, renderer, grids, presizes };
  };

  const a = makePane("pane-a");
  const b = makePane("pane-b");
  const { surface, frames } = createMockSurface(a.renderer);
  const stage = new CanvasStage(host, surface);
  const key = tabKey("space-1", "tab-1");
  const initialRoot: LayoutNode = {
    type: "row",
    id: "split-root",
    children: [
      { type: "block", id: "pane-a", size: { weight: 1 }, content: { terminal: "term-a" } },
      { type: "block", id: "pane-b", size: { weight: 3 }, content: { terminal: "term-b" } },
    ],
  };

  stage.setTab(key, { element: tree, root: initialRoot, expanded: undefined, presented: true });
  stage.registerLeaf(key, "pane-a", a.leaf);
  stage.registerLeaf(key, "pane-b", b.leaf);
  stage.setPaneChrome(key, "pane-a", paneChrome("A"));
  stage.setPaneChrome(key, "pane-b", paneChrome("B"));
  for (const pane of [a, b]) {
    stage.registerPane({
      renderer: pane.renderer,
      viewport: pane.viewport,
      cell: () => ({ width: 10, height: 20 }),
      onGrid: (grid) => pane.grids.push(grid),
      presize: (grid) => {
        pane.presizes.push(grid);
        return Promise.resolve();
      },
    });
  }

  const snapshotRects = () => {
    const rects = new Map<string, Rect>();
    const rectA = stage.paneRect(key, "pane-a");
    const rectB = stage.paneRect(key, "pane-b");
    if (rectA) rects.set("pane-a", rectA);
    if (rectB) rects.set("pane-b", rectB);
    return rects;
  };

  const clearRecorded = () => {
    frames.length = 0;
    a.grids.length = 0;
    b.grids.length = 0;
    a.presizes.length = 0;
    b.presizes.length = 0;
  };

  return { stage, key, tree, a, b, frames, initialRoot, snapshotRects, clearRecorded };
}

describe("CanvasStage.transitionPanes", () => {
  afterEach(() => {
    setSkipAnimationsInTests(true);
    vi.useRealTimers();
    vi.restoreAllMocks();
    document.body.innerHTML = "";
  });

  test("keeps synchronous relayout behavior unchanged when transitionPanes is not called", () => {
    const { stage, key, tree, a, b, frames, clearRecorded } = createTwoPaneFixture(818, 612);
    clearRecorded();

    const swappedRoot: LayoutNode = {
      type: "row",
      id: "split-root",
      children: [
        { type: "block", id: "pane-b", size: { weight: 1 }, content: { terminal: "term-b" } },
        { type: "block", id: "pane-a", size: { weight: 3 }, content: { terminal: "term-a" } },
      ],
    };
    stage.setTab(key, { element: tree, root: swappedRoot, expanded: undefined, presented: true });

    expect(frames).toHaveLength(1);
    expect(frames[0]?.panes.every((pane) => pane.scale === undefined)).toBe(true);
    expect(a.grids).toHaveLength(1);
    expect(b.grids).toHaveLength(1);
    stage.dispose();
  });

  test("interpolates pane rects, header chrome, and content scale per frame, then reports grid once on settle", async () => {
    vi.useFakeTimers();
    setSkipAnimationsInTests(false);
    const { stage, key, a, b, frames, snapshotRects, clearRecorded } = createTwoPaneFixture(
      818,
      612,
    );
    const fromRects = snapshotRects();
    const fromA = fromRects.get("pane-a")!;
    const fromB = fromRects.get("pane-b")!;
    clearRecorded();

    const swappedRoot: LayoutNode = {
      type: "row",
      id: "split-root",
      children: [
        { type: "block", id: "pane-b", size: { weight: 1 }, content: { terminal: "term-b" } },
        { type: "block", id: "pane-a", size: { weight: 3 }, content: { terminal: "term-a" } },
      ],
    };
    const onComplete = vi.fn();
    stage.transitionPanes(key, fromRects, { root: swappedRoot, onComplete });

    // Frame 0 renders at the starting rects with zero grid reports.
    expect(frames).toHaveLength(1);
    expect(Number.parseFloat(a.leaf.style.left)).toBe(fromA.x);
    expect(Number.parseFloat(b.leaf.style.left)).toBe(fromB.x);
    expect(a.grids).toEqual([]);
    expect(b.grids).toEqual([]);
    expect(onComplete).not.toHaveBeenCalled();

    // Advance partway through the 300ms transition: panes are mid-flight, scaled, header chrome follows, still zero grid reports.
    await vi.advanceTimersByTimeAsync(150);
    expect(frames.length).toBeGreaterThan(2);
    const midFrame = frames.at(-1)!;
    const midPaneA = midFrame.panes.find((pane) => pane.renderer === a.renderer)!;
    const midPaneB = midFrame.panes.find((pane) => pane.renderer === b.renderer)!;
    expect(midPaneA.clip.x).toBeGreaterThan(fromA.x);
    expect(midPaneA.clip.x).toBeLessThan(fromB.x);
    expect(midPaneB.clip.x).toBeLessThan(fromB.x);
    expect(midPaneB.clip.x).toBeGreaterThan(fromA.x);
    // Pane A grew from 200px to 600px wide so scale.x > 1; Pane B shrank from 600px to 200px so scale.x < 1.
    expect(midPaneA.scale?.x).toBeGreaterThan(1);
    expect(midPaneB.scale?.x).toBeLessThan(1);
    // Header chrome moves with the interpolated pane rects.
    expect(midFrame.titleBars?.map((bar) => bar.rect.x)).toEqual(
      expect.arrayContaining([midPaneA.clip.x, midPaneB.clip.x]),
    );
    expect(a.grids).toEqual([]);
    expect(b.grids).toEqual([]);
    expect(a.presizes).toEqual([]);
    expect(b.presizes).toEqual([]);

    // Finish the 300ms transition: settles at exact target rects with 1:1 scale and exactly one grid report per pane.
    await vi.advanceTimersByTimeAsync(300);
    expect(onComplete).toHaveBeenCalledTimes(1);
    const finalFrame = frames.at(-1)!;
    const finalPaneA = finalFrame.panes.find((pane) => pane.renderer === a.renderer)!;
    const finalPaneB = finalFrame.panes.find((pane) => pane.renderer === b.renderer)!;
    expect(finalPaneA.clip.x).toBe(fromB.x);
    expect(finalPaneB.clip.x).toBe(fromA.x);
    expect(finalPaneA.scale).toBeUndefined();
    expect(finalPaneB.scale).toBeUndefined();
    expect(a.grids).toHaveLength(1);
    expect(b.grids).toHaveLength(1);
    expect(a.grids[0]).toEqual({ cols: 58, rows: 27 });
    expect(b.grids[0]).toEqual({ cols: 18, rows: 27 });

    stage.dispose();
  });

  test("interrupting an active transition continues from current interpolated rects and scale without jumping", async () => {
    vi.useFakeTimers();
    setSkipAnimationsInTests(false);
    const { stage, key, a, b, frames, initialRoot, snapshotRects, clearRecorded } =
      createTwoPaneFixture(818, 612);
    const fromRects = snapshotRects();
    const fromA = fromRects.get("pane-a")!;
    const fromB = fromRects.get("pane-b")!;
    clearRecorded();

    const swappedRoot: LayoutNode = {
      type: "row",
      id: "split-root",
      children: [
        { type: "block", id: "pane-b", size: { weight: 1 }, content: { terminal: "term-b" } },
        { type: "block", id: "pane-a", size: { weight: 3 }, content: { terminal: "term-a" } },
      ],
    };
    const firstComplete = vi.fn();
    stage.transitionPanes(key, fromRects, { root: swappedRoot, onComplete: firstComplete });

    await vi.advanceTimersByTimeAsync(120);
    const midFrame = frames.at(-1)!;
    const midPaneA = midFrame.panes.find((pane) => pane.renderer === a.renderer)!;
    const midPaneB = midFrame.panes.find((pane) => pane.renderer === b.renderer)!;
    expect(midPaneA.clip.x).toBeGreaterThan(fromA.x);
    expect(midPaneA.clip.x).toBeLessThan(fromB.x);
    expect(a.grids).toEqual([]);
    expect(b.grids).toEqual([]);

    // Interrupt mid-flight (e.g. rollback back to initialRoot): frame 0 of the new transition starts from the exact current interpolated rect and scale.
    const countBeforeInterrupt = frames.length;
    const secondComplete = vi.fn();
    stage.transitionPanes(key, snapshotRects(), { root: initialRoot, onComplete: secondComplete });

    expect(firstComplete).not.toHaveBeenCalled();
    expect(a.grids).toEqual([]);
    expect(b.grids).toEqual([]);

    const resumeFrame = frames[countBeforeInterrupt]!;
    const resumePaneA = resumeFrame.panes.find((pane) => pane.renderer === a.renderer)!;
    const resumePaneB = resumeFrame.panes.find((pane) => pane.renderer === b.renderer)!;
    expect(resumePaneA.clip).toEqual(midPaneA.clip);
    expect(resumePaneB.clip).toEqual(midPaneB.clip);
    expect(resumePaneA.scale).toEqual(midPaneA.scale);
    expect(resumePaneB.scale).toEqual(midPaneB.scale);

    // Partway through rollback: pane A moves back toward its original x while grids stay deferred.
    await vi.advanceTimersByTimeAsync(120);
    const returnMid = frames.at(-1)!.panes.find((pane) => pane.renderer === a.renderer)!;
    expect(returnMid.clip.x).toBeLessThan(midPaneA.clip.x);
    expect(returnMid.clip.x).toBeGreaterThan(fromA.x);
    expect(a.grids).toEqual([]);
    expect(b.grids).toEqual([]);

    // Settle rollback: restores initial geometry, clears scale, and reports final grid exactly once per pane.
    await vi.advanceTimersByTimeAsync(300);
    expect(firstComplete).not.toHaveBeenCalled();
    expect(secondComplete).toHaveBeenCalledTimes(1);
    const settledFrame = frames.at(-1)!;
    const settledA = settledFrame.panes.find((pane) => pane.renderer === a.renderer)!;
    const settledB = settledFrame.panes.find((pane) => pane.renderer === b.renderer)!;
    expect(settledA.clip.x).toBe(fromA.x);
    expect(settledB.clip.x).toBe(fromB.x);
    expect(settledA.scale).toBeUndefined();
    expect(settledB.scale).toBeUndefined();
    expect(a.grids).toHaveLength(1);
    expect(b.grids).toHaveLength(1);
    expect(a.grids[0]).toEqual({ cols: 18, rows: 27 });
    expect(b.grids[0]).toEqual({ cols: 58, rows: 27 });

    stage.dispose();
  });

  test("skips positional interpolation and settles immediately when prefers-reduced-motion matches", () => {
    setSkipAnimationsInTests(false);
    vi.spyOn(window, "matchMedia").mockImplementation(
      (query: string) =>
        ({
          matches: query === "(prefers-reduced-motion: reduce)",
          media: query,
          onchange: null,
          addEventListener: () => undefined,
          removeEventListener: () => undefined,
          addListener: () => undefined,
          removeListener: () => undefined,
          dispatchEvent: () => false,
        }) as MediaQueryList,
    );

    const { stage, key, a, b, frames, snapshotRects, clearRecorded } = createTwoPaneFixture(
      818,
      612,
    );
    const fromRects = snapshotRects();
    const fromA = fromRects.get("pane-a")!;
    const fromB = fromRects.get("pane-b")!;
    clearRecorded();

    const swappedRoot: LayoutNode = {
      type: "row",
      id: "split-root",
      children: [
        { type: "block", id: "pane-b", size: { weight: 1 }, content: { terminal: "term-b" } },
        { type: "block", id: "pane-a", size: { weight: 3 }, content: { terminal: "term-a" } },
      ],
    };
    const onComplete = vi.fn();
    stage.transitionPanes(key, fromRects, { root: swappedRoot, onComplete });

    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(frames).toHaveLength(1);
    const paneA = frames[0]!.panes.find((pane) => pane.renderer === a.renderer)!;
    const paneB = frames[0]!.panes.find((pane) => pane.renderer === b.renderer)!;
    expect(paneA.clip.x).toBe(fromB.x);
    expect(paneB.clip.x).toBe(fromA.x);
    expect(paneA.scale).toBeUndefined();
    expect(paneB.scale).toBeUndefined();
    expect(a.grids).toHaveLength(1);
    expect(b.grids).toHaveLength(1);

    stage.dispose();
  });

  test("sidebar deferral and pane transition deferral do not clobber each other", async () => {
    vi.useFakeTimers();
    setSkipAnimationsInTests(false);
    const { stage, key, a, b, initialRoot, snapshotRects, clearRecorded } = createTwoPaneFixture(
      818,
      612,
    );
    const swappedRoot: LayoutNode = {
      type: "row",
      id: "split-root",
      children: [
        { type: "block", id: "pane-b", size: { weight: 1 }, content: { terminal: "term-b" } },
        { type: "block", id: "pane-a", size: { weight: 3 }, content: { terminal: "term-a" } },
      ],
    };

    // Case 1: sidebar ends mid-transition -> transition keeps grids deferred until it settles.
    const from1 = snapshotRects();
    clearRecorded();
    stage.setGridDeferred(true);
    stage.transitionPanes(key, from1, { root: swappedRoot });
    await vi.advanceTimersByTimeAsync(100);
    stage.setGridDeferred(false);
    expect(a.grids).toEqual([]);
    expect(b.grids).toEqual([]);

    await vi.advanceTimersByTimeAsync(300);
    expect(a.grids).toHaveLength(1);
    expect(b.grids).toHaveLength(1);

    // Case 2: transition settles while sidebar is still animating -> sidebar keeps grids deferred until setGridDeferred(false).
    const from2 = snapshotRects();
    clearRecorded();
    stage.setGridDeferred(true);
    stage.transitionPanes(key, from2, { root: initialRoot });
    await vi.advanceTimersByTimeAsync(400);
    expect(a.grids).toEqual([]);
    expect(b.grids).toEqual([]);

    stage.setGridDeferred(false);
    expect(a.grids).toHaveLength(1);
    expect(b.grids).toHaveLength(1);

    stage.dispose();
  });

  test("stops active transitions cleanly on removeTab and dispose", async () => {
    vi.useFakeTimers();
    setSkipAnimationsInTests(false);

    // removeTab stops active animation without firing onComplete or stale grids.
    const first = createTwoPaneFixture(818, 612);
    const from1 = first.snapshotRects();
    first.clearRecorded();
    const swappedRoot: LayoutNode = {
      type: "row",
      id: "split-root",
      children: [
        { type: "block", id: "pane-b", size: { weight: 1 }, content: { terminal: "term-b" } },
        { type: "block", id: "pane-a", size: { weight: 3 }, content: { terminal: "term-a" } },
      ],
    };
    const onRemoveComplete = vi.fn();
    first.stage.transitionPanes(first.key, from1, {
      root: swappedRoot,
      onComplete: onRemoveComplete,
    });
    await vi.advanceTimersByTimeAsync(80);
    first.stage.removeTab(first.key);
    const framesAfterRemove = first.frames.length;
    await vi.advanceTimersByTimeAsync(400);
    expect(onRemoveComplete).not.toHaveBeenCalled();
    expect(first.frames).toHaveLength(framesAfterRemove);
    expect(first.a.grids).toEqual([]);
    first.stage.dispose();

    // dispose stops active animation without firing onComplete or drawing frames after disposal.
    const second = createTwoPaneFixture(818, 612);
    const from2 = second.snapshotRects();
    second.clearRecorded();
    const onDisposeComplete = vi.fn();
    second.stage.transitionPanes(second.key, from2, {
      root: swappedRoot,
      onComplete: onDisposeComplete,
    });
    await vi.advanceTimersByTimeAsync(80);
    second.stage.dispose();
    const framesAfterDispose = second.frames.length;
    await vi.advanceTimersByTimeAsync(400);
    expect(onDisposeComplete).not.toHaveBeenCalled();
    expect(second.frames).toHaveLength(framesAfterDispose);
    expect(second.a.grids).toEqual([]);
  });

  test("preserves transition deferral when setTab delivers an updated root mid-flight", async () => {
    vi.useFakeTimers();
    setSkipAnimationsInTests(false);
    const { stage, key, tree, a, b, snapshotRects, clearRecorded } = createTwoPaneFixture(818, 612);
    const fromRects = snapshotRects();
    clearRecorded();

    const predictedRoot: LayoutNode = {
      type: "row",
      id: "split-root",
      children: [
        { type: "block", id: "pane-b", size: { weight: 1 }, content: { terminal: "term-b" } },
        { type: "block", id: "pane-a", size: { weight: 3 }, content: { terminal: "term-a" } },
      ],
    };
    stage.transitionPanes(key, fromRects, { root: predictedRoot });

    await vi.advanceTimersByTimeAsync(100);
    // Authoritative server snapshot arrives with a fresh object reference mid-transition.
    const authoritativeRoot: LayoutNode = {
      type: "row",
      id: "split-root",
      children: [
        { type: "block", id: "pane-b", size: { weight: 1 }, content: { terminal: "term-b" } },
        { type: "block", id: "pane-a", size: { weight: 3 }, content: { terminal: "term-a" } },
      ],
    };
    stage.setTab(key, {
      element: tree,
      root: authoritativeRoot,
      expanded: undefined,
      presented: true,
    });
    expect(a.grids).toEqual([]);
    expect(b.grids).toEqual([]);

    await vi.advanceTimersByTimeAsync(300);
    expect(a.grids).toHaveLength(1);
    expect(b.grids).toHaveLength(1);
    stage.dispose();
  });
});

describe("CanvasStage foreground-scoped DOM observers", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    document.body.innerHTML = "";
  });

  test("binds DOM observers and live relayout measurements only to the presented tab while preserving background presize", async () => {
    vi.useFakeTimers();
    const host = document.createElement("div");
    stubBox(host, { width: 800, height: 600 });

    const fg = createCardTree({
      space: "space-1",
      tab: "tab-fg",
      pane: "pane-fg",
      chrome: "",
      radius: "12px",
      leafSize: { width: 788, height: 588 },
      viewportBox: { left: 0, top: 32, width: 788, height: 556 },
    });
    const fgHeader = document.createElement("header");
    fgHeader.dataset.slot = "pane-card-head";
    const fgTitle = document.createElement("span");
    fgTitle.textContent = "Foreground initial";
    fgHeader.append(fgTitle);
    fg.card.prepend(fgHeader);
    stubBox(fgHeader, { left: 0, top: 0, width: 788, height: 32 });

    const bg = createCardTree({
      space: "space-2",
      tab: "tab-bg",
      pane: "pane-bg",
      chrome: "",
      radius: "12px",
      hidden: true,
    });
    const bgHeader = document.createElement("header");
    bgHeader.dataset.slot = "pane-card-head";
    const bgTitle = document.createElement("span");
    bgTitle.textContent = "Background initial";
    bgHeader.append(bgTitle);
    bg.card.prepend(bgHeader);
    stubBox(bgHeader, { left: 0, top: 0, width: 0, height: 0 });

    host.append(fg.tree, bg.tree);
    document.body.append(host);

    const fgRenderer = createMockRenderer();
    const bgRenderer = createMockRenderer();
    const { surface, frames } = createMockSurface(fgRenderer);
    const stage = new CanvasStage(host, surface);

    const keyFg = tabKey("space-1", "tab-fg");
    const keyBg = tabKey("space-2", "tab-bg");
    const bgGrids: Array<{ cols: number; rows: number }> = [];
    const bgPresizes: Array<{ cols: number; rows: number }> = [];

    stage.setTab(keyFg, {
      element: fg.tree,
      root: { type: "block", id: "pane-fg", content: { terminal: "t-fg" } },
      expanded: undefined,
      presented: true,
    });
    stage.registerLeaf(keyFg, "pane-fg", fg.leaf);
    stage.registerPane({
      renderer: fgRenderer,
      viewport: fg.viewport,
      cell: () => ({ width: 10, height: 20 }),
      onGrid: vi.fn(),
    });

    stage.setTab(keyBg, {
      element: bg.tree,
      root: { type: "block", id: "pane-bg", content: { terminal: "t-bg" } },
      expanded: undefined,
      presented: false,
    });
    stage.registerLeaf(keyBg, "pane-bg", bg.leaf);
    stage.registerPane({
      renderer: bgRenderer,
      viewport: bg.viewport,
      cell: () => ({ width: 0, height: 0 }),
      onGrid: (grid) => bgGrids.push(grid),
      onPresented: (presented) => {
        if (presented) {
          stubBox(bg.leaf, { width: 788, height: 588 });
          stubBox(bgHeader, { left: 0, top: 0, width: 788, height: 32 });
          stubBox(bg.viewport, { left: 0, top: 32, width: 788, height: 556 });
        }
      },
      presize: (grid) => {
        bgPresizes.push(grid);
        return Promise.resolve();
      },
    });

    // Background pane still borrows insets + typical cell and runs PTY presize while hidden.
    expect(bgGrids.at(-1)).toEqual({ cols: 77, rows: 27 });
    await vi.advanceTimersByTimeAsync(1_500);
    expect(bgPresizes).toEqual([{ cols: 77, rows: 27 }]);

    // Background title bar changes must NOT trigger foreground chrome repaints.
    frames.length = 0;
    stage.setPaneChrome(keyBg, "pane-bg", paneChrome("Background mutated"));
    expect(frames).toHaveLength(0);

    // Foreground title bar changes DO trigger a chrome repaint; republishing identical content does not.
    stage.setPaneChrome(keyFg, "pane-fg", paneChrome("Foreground mutated"));
    expect(frames).toHaveLength(1);
    expect(frames[0]?.titleBars?.map((bar) => bar.chrome.title)).toEqual(["Foreground mutated"]);
    stage.setPaneChrome(keyFg, "pane-fg", paneChrome("Foreground mutated"));
    expect(frames).toHaveLength(1);

    // Live DOM measurement during relayout(true) visits only the presented tab's viewport.
    const fgViewportBoxSpy = vi.spyOn(fg.viewport, "getBoundingClientRect");
    const bgViewportBoxSpy = vi.spyOn(bg.viewport, "getBoundingClientRect");
    fgViewportBoxSpy.mockClear();
    bgViewportBoxSpy.mockClear();
    stage.relayout(true);
    expect(fgViewportBoxSpy).toHaveBeenCalled();
    expect(bgViewportBoxSpy).not.toHaveBeenCalled();

    // Present background tab in place: attaches observers to keyBg and detaches them from keyFg before measurement/relayout.
    frames.length = 0;
    stage.present(keyBg);
    expect(bg.tree.hidden).toBe(false);
    expect(fg.tree.hidden).toBe(true);
    expect(frames).toHaveLength(1);
    expect(frames[0]?.panes[0]?.renderer).toBe(bgRenderer);

    // Old foreground tab (now background) no longer triggers chrome repaints.
    frames.length = 0;
    stage.setPaneChrome(keyFg, "pane-fg", paneChrome("Old foreground mutated in background"));
    expect(frames).toHaveLength(0);

    // Newly presented tab triggers chrome repaints on title bar changes and owns live relayout measurement.
    stage.setPaneChrome(keyBg, "pane-bg", paneChrome("New foreground mutated"));
    expect(frames).toHaveLength(1);

    fgViewportBoxSpy.mockClear();
    bgViewportBoxSpy.mockClear();
    stage.relayout(true);
    expect(bgViewportBoxSpy).toHaveBeenCalled();
    expect(fgViewportBoxSpy).not.toHaveBeenCalled();

    stage.dispose();
  });
});

describe("CanvasStage hidden-layer parking and synchronous unpark (SIGO-462)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.innerHTML = "";
  });

  test("starts parked when mounted inactive, skips layout and chrome on hidden resizes, and unparks synchronously in present() and setActive()", async () => {
    let stageWidth = 800;
    const host = document.createElement("div");
    vi.spyOn(host, "getBoundingClientRect").mockImplementation(
      () => new DOMRect(0, 0, stageWidth, 600),
    );
    const { tree, leaf, card, viewport } = createCardTree({
      space: "machine-space",
      tab: "machine-tab",
      pane: "machine-pane",
      chrome: "",
      radius: "12px",
      leafSize: { width: 788, height: 588 },
      viewportBox: { left: 0, top: 32, width: 788, height: 556 },
    });
    const header = document.createElement("header");
    header.dataset.slot = "pane-card-head";
    const title = document.createElement("span");
    title.textContent = "Remote shell";
    header.append(title);
    card.prepend(header);
    stubBox(header, { left: 0, top: 0, width: 788, height: 32 });
    host.append(tree);
    document.body.append(host);

    const renderer = createMockRenderer();
    const { surface, frames, parkedHistory, isParked } = createMockSurface(renderer);

    // Mount initially in a hidden workbench layer (`windowRole === "hidden"`).
    const stage = new CanvasStage(host, surface, { active: false });
    expect(isParked()).toBe(true);
    expect(parkedHistory).toEqual([true]);

    const key = tabKey("machine-space", "machine-tab");
    const grids: Array<{ cols: number; rows: number }> = [];
    const presentedEvents: boolean[] = [];
    const callOrder: string[] = [];

    const origSetParked = surface.setParked.bind(surface);
    surface.setParked = (next) => {
      callOrder.push(`setParked:${String(next)}`);
      origSetParked(next);
    };
    const origLayout = surface.layout.bind(surface);
    surface.layout = (frame) => {
      callOrder.push(
        `layout:${frame.width}x${frame.height}:panes=${frame.panes.length}:chrome=${frame.titleBars?.length ?? 0}`,
      );
      return origLayout(frame);
    };

    stage.setTab(key, {
      element: tree,
      root: { type: "block", id: "machine-pane", content: { terminal: "remote/t1" } },
      expanded: undefined,
      presented: true,
    });
    stage.registerLeaf(key, "machine-pane", leaf);
    stage.setPaneChrome(key, "machine-pane", paneChrome("Remote shell"));
    stage.registerPane({
      renderer,
      viewport,
      cell: () => ({ width: 10, height: 20 }),
      onGrid: (grid) => grids.push(grid),
      onPresented: (shown) => {
        presentedEvents.push(shown);
        callOrder.push(`onPresented:${String(shown)}`);
      },
    });

    // Hidden layer computes initial grid for local-vt without presenting to surface or snapshotting chrome.
    expect(grids.at(-1)).toEqual({ cols: 77, rows: 27 });
    expect(frames).toHaveLength(0);

    // Window expands and header mutates while layer stays hidden: zero surface layouts or chrome snapshots.
    stageWidth = 1000;
    window.dispatchEvent(new Event("resize"));
    stage.setPaneChrome(key, "machine-pane", paneChrome("Remote shell ready"));
    expect(frames).toHaveLength(0);
    expect(isParked()).toBe(true);

    // Clicking the Machine target Space calls `stage.present(key)` synchronously BEFORE React updates `windowRole` to `"active"`.
    callOrder.length = 0;
    stage.present(key);
    expect(isParked()).toBe(false);
    expect(presentedEvents).toEqual([true]);
    expect(frames).toHaveLength(1);
    expect(frames[0]?.width).toBe(1000);
    expect(frames[0]?.panes).toHaveLength(1);
    expect(frames[0]?.titleBars?.map((bar) => bar.chrome.title)).toEqual(["Remote shell ready"]);
    expect(callOrder).toEqual([
      "setParked:false",
      "onPresented:true",
      "layout:1000x600:panes=1:chrome=1",
    ]);

    // React's post-commit `useLayoutEffect` calling `setActive(true)` is an idempotent no-op (no duplicate frame).
    stage.setActive(true);
    expect(frames).toHaveLength(1);

    // Switching back to another core calls `stage.setActive(false)`: drops foreground presentation and parks surface.
    stage.setActive(false);
    expect(isParked()).toBe(true);
    expect(presentedEvents).toEqual([true, false]);

    // Window resizes and header mutates while parked again: zero surface layouts.
    frames.length = 0;
    stageWidth = 1120;
    window.dispatchEvent(new Event("resize"));
    stage.setPaneChrome(key, "machine-pane", paneChrome("Remote shell background"));
    expect(frames).toHaveLength(0);

    // Returning via `setActive(true)` (e.g. closing standalone terminal page via Back navigation) unparks and draws fresh chrome synchronously.
    stage.setActive(true);
    expect(isParked()).toBe(false);
    expect(frames).toHaveLength(1);
    expect(frames[0]?.width).toBe(1120);
    expect(frames[0]?.panes).toHaveLength(1);
    expect(frames[0]?.titleBars).toHaveLength(1);

    stage.dispose();
  });
});
