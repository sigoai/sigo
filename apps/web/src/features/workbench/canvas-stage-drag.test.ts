import type { LayoutNode } from "@sigo/layout/contract";
import type {
  SurfaceLayout,
  TerminalRenderer,
  TerminalRendererSurface,
} from "@sigo/terminal-renderer/client";
import { afterEach, describe, expect, test, vi } from "vitest";

import { CanvasStage, tabKey } from "./canvas-stage.ts";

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

function createMockSurface(defaultRenderer: TerminalRenderer) {
  const frames: SurfaceLayout[] = [];
  let seq = 0;
  const surface: TerminalRendererSurface = {
    attach: vi.fn(),
    setParked: vi.fn(),
    createRenderer: () => defaultRenderer,
    setChromeTokens: vi.fn(),
    layout: (frame) => {
      frames.push(frame);
      seq += 1;
      return seq;
    },
    whenPresented: () => Promise.resolve({ seq, drawMs: 0 }),
    dispose: vi.fn(),
  };
  return { surface, frames };
}

describe("CanvasStage drag geometry and dim wash (SIGO-436)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.innerHTML = "";
  });

  test("tabGeometry returns pane rects and inner layout bounds from the layout engine", () => {
    const host = document.createElement("div");
    vi.spyOn(host, "getBoundingClientRect").mockImplementation(() => new DOMRect(0, 0, 800, 600));
    const tree = document.createElement("div");
    tree.style.setProperty("--pane-gap", "6px");
    host.append(tree);
    document.body.append(host);

    const { surface } = createMockSurface(createMockRenderer());
    const stage = new CanvasStage(host, surface);
    const key = tabKey("sp-1", "tb-1");
    const root: LayoutNode = {
      id: "tb-1",
      type: "row",
      children: [
        { id: "p-left", type: "block", content: { terminal: "t1" } },
        { id: "p-right", type: "block", content: { terminal: "t2" } },
      ],
    };
    stage.setTab(key, { element: tree, root, expanded: undefined, presented: true });

    const geometry = stage.tabGeometry(key);
    expect(geometry).toBeDefined();
    expect(geometry?.layout).toEqual({ x: 6, y: 6, width: 788, height: 588 });
    expect(geometry?.panes.get("p-left")).toEqual(stage.paneRect(key, "p-left"));
    expect(geometry?.panes.get("p-right")).toEqual(stage.paneRect(key, "p-right"));

    stage.dispose();
  });

  test("setDimmedPane hands the dimmed pane rect to the renderer and drops it when cleared", () => {
    const host = document.createElement("div");
    vi.spyOn(host, "getBoundingClientRect").mockImplementation(() => new DOMRect(0, 0, 800, 600));
    const tree = document.createElement("div");
    const leaf = document.createElement("div");
    leaf.dataset.layoutPane = "p-left";
    const card = document.createElement("section");
    card.dataset.slot = "pane-card";
    card.style.borderRadius = "16px";
    leaf.append(card);
    tree.append(leaf);
    host.append(tree);
    document.body.append(host);

    const { surface, frames } = createMockSurface(createMockRenderer());
    const stage = new CanvasStage(host, surface);
    const key = tabKey("sp-1", "tb-1");
    stage.setTab(key, {
      element: tree,
      root: {
        id: "tb-1",
        type: "row",
        children: [
          { id: "p-left", type: "block", content: { terminal: "t1" } },
          { id: "p-right", type: "block", content: { terminal: "t2" } },
        ],
      },
      expanded: undefined,
      presented: true,
    });
    stage.registerLeaf(key, "p-left", leaf);

    frames.length = 0;
    stage.setDimmedPane(key, "p-left");
    expect(frames).toHaveLength(1);
    expect(frames[0]?.dims).toEqual([stage.paneRect(key, "p-left")]);

    // Repeating with same pane is a no-op.
    stage.setDimmedPane(key, "p-left");
    expect(frames).toHaveLength(1);

    // Clearing removes the dim wash.
    stage.setDimmedPane(key, undefined);
    expect(frames).toHaveLength(2);
    expect(frames[1]?.dims).toEqual([]);

    stage.dispose();
  });
});
