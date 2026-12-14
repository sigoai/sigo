// Shared fixtures for the canvas stage suites: mock renderer/surface, DOM card trees, and single- and
// two-pane stage fixtures. Test files keep their scenarios; only construction lives here.
import type { LayoutNode } from "@sigo/layout/contract";
import type {
  PaneChrome,
  SurfaceLayout,
  TerminalRenderer,
  TerminalRendererSurface,
} from "@sigo/terminal-renderer/client";
import { vi } from "vitest";

import { CanvasStage, tabKey } from "../canvas-stage.ts";
import type { Rect } from "../pane-layout.ts";

export function stubBox(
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

export function createMockRenderer(): TerminalRenderer {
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
export function paneChrome(title: string): PaneChrome {
  return {
    focused: true,
    title,
    icon: SHELL_ICON,
    status: "idle",
    muted: false,
    menu: true,
  };
}

export function createMockSurface(defaultRenderer: TerminalRenderer) {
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

export function createCardTree(options: {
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

export function createStageFixture(initialWidth: number, height: number) {
  let stageWidth = initialWidth;
  const host = document.createElement("div");
  vi.spyOn(host, "getBoundingClientRect").mockImplementation(
    () => new DOMRect(0, 0, stageWidth, height),
  );
  const { tree, leaf, viewport } = createCardTree({
    space: "space-1",
    tab: "tab-1",
    pane: "pane-1",
    radius: "",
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

export function createTwoPaneFixture(width: number, height: number) {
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
    card.style.borderRadius = "";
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
