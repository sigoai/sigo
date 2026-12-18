// Presentation acceptance for the single surface: renderer slot pool reuse across scenes, shared glyph atlas across
// surfaces and local-font updates, and parking a hidden surface while preserving pane SABs and Kitty textures.
import { ScreenWriter } from "@sigo/terminal-vt/screen";
import { afterEach, beforeAll, describe, expect, test } from "vitest";

import type { TerminalRendererLook } from "./client.ts";
import {
  BLUE,
  CELL,
  CHROME_TOKENS,
  COLS,
  CONFIGS,
  RED,
  ROWS,
  TITLE_BAR,
  countDraws,
  disposeSurfaceSuite,
  frame,
  host,
  ink,
  look,
  mountSurface,
  near,
  prepareSurfaceSuite,
  registerCleanup,
  rgbAt,
  shoot,
} from "./testing/surface-fixtures.ts";

let skip: string | undefined;

beforeAll(async () => {
  skip = await prepareSurfaceSuite();
});

afterEach(() => {
  disposeSurfaceSuite();
});

describe.each(CONFIGS)("ActiveRendererPool ($backend)", ({ backend }) => {
  test("cold and warm slot switches submit the complete target scene in the same call, and slots stay bounded by the stage", async (context) => {
    if (skip) return context.skip(skip);
    const gpu = host(backend);
    const container = document.createElement("div");
    Object.assign(container.style, {
      position: "fixed",
      left: "0",
      top: "0",
      width: "600px",
      height: "300px",
    });
    document.body.append(container);
    registerCleanup(() => container.remove());
    const surface = gpu.createSurface();
    registerCleanup(() => surface.dispose());
    surface.attach(container);
    const presented: string[] = [];
    const panes = Array.from({ length: 16 }, (_, index) => {
      const slot = document.createElement("div");
      container.append(slot);
      const renderer = surface.createRenderer();
      registerCleanup(() => renderer.dispose());
      renderer.attach(slot);
      renderer.configure(look(index % 2 ? BLUE : RED));
      const writer = new ScreenWriter(COLS, ROWS);
      writer.publish(frame([`pane ${index}`, "pooled"]), "");
      renderer.attachScreen(writer.buffer);
      registerCleanup(renderer.observePresented((_frame, read) => presented.push(read())));
      return { renderer, writer };
    });
    const rendererAt = (index: number) => {
      const renderer = panes[index]?.renderer;
      if (!renderer) throw new Error(`No pane ${index}`);
      return renderer;
    };
    const place = (indexes: readonly number[]) => {
      presented.length = 0;
      const seq = surface.layout({
        width: 600,
        height: 300,
        panes: indexes.map((index, at) => ({
          renderer: rendererAt(index),
          clip: { x: (at % 4) * 140, y: Math.floor(at / 4) * 60, width: 130, height: 50 },
          origin: { x: 4, y: 4 },
        })),
      });
      return { seq, presented: [...presented] };
    };
    await surface.whenPresented(place([0, 1]).seq);
    await expect.poll(() => gpu.poolStats()?.slots).toBe(2);
    // Seven two-pane scenes across 14 panes: every switch, including cold slots reused from earlier scenes, submits the
    // target scene's full text inside the layout call (zero intermediate frames).
    for (let scene = 1; scene < 8; scene += 1) {
      const pair = [2 * (scene % 8), 2 * (scene % 8) + 1];
      expect(place(pair).presented).toEqual(pair.map((index) => `pane ${index}\npooled`));
      expect(gpu.poolStats()?.slots).toBeLessThanOrEqual(12);
    }
    expect(place([0, 1]).presented).toEqual(["pane 0\npooled", "pane 1\npooled"]);
    // One scene with 16 panes grows the pool elastically; leaving it frees the slots beyond 12.
    const all = panes.map((_, index) => index);
    expect(place(all).presented).toHaveLength(16);
    expect(gpu.poolStats()?.slots).toBe(16);
    expect(place([2, 3]).presented).toEqual(["pane 2\npooled", "pane 3\npooled"]);
    expect(gpu.poolStats()?.slots).toBe(12);
  });
});

describe.each(CONFIGS)("单画布展示（$backend）", ({ backend }) => {
  test("shares the WebGPU glyph atlas across surfaces, renders matching glyph pixels, and redraws all surfaces when local fonts arrive without resetting on new panes", async (context) => {
    if (skip) return context.skip(skip);

    let atlasTextureCreates = 0;
    const origCreateTexture = globalThis.GPUDevice?.prototype.createTexture;
    if (globalThis.GPUDevice?.prototype && typeof origCreateTexture === "function") {
      globalThis.GPUDevice.prototype.createTexture = function (
        this: GPUDevice,
        descriptor: GPUTextureDescriptor,
      ) {
        if (descriptor?.label === "glyph atlas") atlasTextureCreates += 1;
        return origCreateTexture.call(this, descriptor);
      };
      registerCleanup(() => {
        globalThis.GPUDevice.prototype.createTexture = origCreateTexture;
      });
    }

    const customFamily = `"SharedAtlasMono-${backend}", monospace`;
    let resolveFonts: ((fonts: unknown[]) => void) | undefined;
    let queryCount = 0;
    const win = window as unknown as { queryLocalFonts?: () => Promise<unknown[]> };
    const origQueryLocalFonts = win.queryLocalFonts;
    win.queryLocalFonts = () => {
      queryCount += 1;
      return new Promise<unknown[]>((resolve) => {
        resolveFonts = resolve;
      });
    };
    registerCleanup(() => {
      if (origQueryLocalFonts) win.queryLocalFonts = origQueryLocalFonts;
      else delete win.queryLocalFonts;
    });
    if (navigator.permissions) {
      const origPermQuery = navigator.permissions.query.bind(navigator.permissions);
      navigator.permissions.query = (desc: PermissionDescriptor) => {
        if ((desc as { name?: string })?.name === "local-fonts") {
          return Promise.resolve({ state: "granted" } as PermissionStatus);
        }
        return origPermQuery(desc);
      };
      registerCleanup(() => {
        navigator.permissions.query = origPermQuery;
      });
    }

    const customLook: TerminalRendererLook = {
      ...look(RED),
      fontFamily: customFamily,
    };
    const sampleLines = ["Atlas 42", "┌──────┐"] as const;
    const clip = { x: 12, y: 12, width: 160, height: 80 };
    const origin = { x: 8, y: 8 };
    const inkBox = { x: 20, y: 20, width: 80, height: 40 };

    const mountLayer = (left: number) => {
      const layerHost = host(backend);
      const container = document.createElement("div");
      Object.assign(container.style, {
        position: "fixed",
        left: `${left}px`,
        top: "0",
        width: "240px",
        height: "140px",
        background: "#ffffff",
      });
      document.body.append(container);
      registerCleanup(() => container.remove());
      const surface = layerHost.createSurface();
      registerCleanup(() => surface.dispose());
      surface.attach(container);
      const openLayerPane = () => {
        const slot = document.createElement("div");
        container.append(slot);
        const pane = surface.createRenderer({ report: true });
        registerCleanup(() => pane.dispose());
        pane.attach(slot);
        pane.configure(customLook);
        const writer = new ScreenWriter(COLS, ROWS);
        writer.publish(frame(sampleLines), "");
        pane.attachScreen(writer.buffer);
        return { pane, writer };
      };
      return { layerHost, container, surface, openLayerPane };
    };

    const layerA = mountLayer(0);
    const paneA1 = layerA.openLayerPane();
    const seqA1 = layerA.surface.layout({
      width: 240,
      height: 140,
      panes: [{ renderer: paneA1.pane, clip, origin }],
    });
    await expect.poll(() => paneA1.pane.readText()).toBe("Atlas 42\n┌──────┐");
    await layerA.surface.whenPresented(seqA1);
    await expect
      .poll(async () => ink(await shoot(layerA.container), inkBox, layerA.container, RED))
      .toBeGreaterThan(30);
    const chosenBackend = await layerA.layerHost.backend;
    const atlasAfterLayerA = atlasTextureCreates;

    // Opening a second surface + pane on the same page with identical glyph metrics must reuse the WebDevice glyph atlas on WebGPU.
    const layerB = mountLayer(260);
    const paneB1 = layerB.openLayerPane();
    const seqB1 = layerB.surface.layout({
      width: 240,
      height: 140,
      panes: [{ renderer: paneB1.pane, clip, origin }],
    });
    await expect.poll(() => paneB1.pane.readText()).toBe("Atlas 42\n┌──────┐");
    await layerB.surface.whenPresented(seqB1);
    await expect
      .poll(async () => ink(await shoot(layerB.container), inkBox, layerB.container, RED))
      .toBeGreaterThan(30);

    expect(chosenBackend === "webgpu" ? atlasTextureCreates : atlasAfterLayerA).toBe(
      atlasAfterLayerA,
    );
    expect(queryCount).toBe(1);

    const shotABefore = await shoot(layerA.container);
    const shotBBefore = await shoot(layerB.container);
    const inkABefore = ink(shotABefore, inkBox, layerA.container, RED);
    const inkBBefore = ink(shotBBefore, inkBox, layerB.container, RED);
    expect(Math.abs(inkABefore - inkBBefore)).toBeLessThanOrEqual(4);

    // Deliver newly discovered local font bytes (bold face registered as Regular so glyph stroke coverage increases deterministically).
    const boldFontResponse = await fetch(
      new URL(
        "../../../crates/sigo-terminal-renderer/fonts/JetBrainsMono-Bold.ttf",
        import.meta.url,
      ).href,
    );
    const boldBlob = await boldFontResponse.blob();
    const renderedA = paneA1.pane.whenRendered(AbortSignal.timeout(5000));
    const renderedB = paneB1.pane.whenRendered(AbortSignal.timeout(5000));
    resolveFonts?.([
      {
        family: `SharedAtlasMono-${backend}`,
        style: "Regular",
        postscriptName: "SharedAtlasMono-Regular",
        blob: () => Promise.resolve(boldBlob),
      },
    ]);
    await Promise.all([renderedA, renderedB]);

    // Both surfaces must transition away from the pre-arrival platform fallback font and match each other on the newly registered face.
    await expect
      .poll(async () =>
        Math.abs(ink(await shoot(layerA.container), inkBox, layerA.container, RED) - inkABefore),
      )
      .toBeGreaterThanOrEqual(15);
    await expect
      .poll(async () =>
        Math.abs(ink(await shoot(layerB.container), inkBox, layerB.container, RED) - inkBBefore),
      )
      .toBeGreaterThanOrEqual(15);
    const shotAAfterFont = await shoot(layerA.container);
    const shotBAfterFont = await shoot(layerB.container);
    const inkAAfterFont = ink(shotAAfterFont, inkBox, layerA.container, RED);
    const inkBAfterFont = ink(shotBAfterFont, inkBox, layerB.container, RED);
    expect(inkAAfterFont).toBeGreaterThan(30);
    expect(Math.abs(inkAAfterFont - inkBAfterFont)).toBeLessThanOrEqual(4);

    // Opening another pane joining the already-populated shared atlas must NOT allocate new atlas textures or reset/redraw layer A.
    const atlasBeforePaneB2 = atlasTextureCreates;
    let layerAPresented = 0;
    const stopObservingA = paneA1.pane.observePresented(() => {
      layerAPresented += 1;
    });
    registerCleanup(stopObservingA);

    const paneB2 = layerB.openLayerPane();
    const clipB2 = { x: 12, y: 80, width: 160, height: 52 };
    const seqB2 = layerB.surface.layout({
      width: 240,
      height: 140,
      panes: [
        { renderer: paneB1.pane, clip: { ...clip, height: 60 }, origin },
        { renderer: paneB2.pane, clip: clipB2, origin },
      ],
    });
    await expect.poll(() => paneB2.pane.readText()).toBe("Atlas 42\n┌──────┐");
    await layerB.surface.whenPresented(seqB2);
    expect(chosenBackend === "webgpu" ? atlasTextureCreates : atlasBeforePaneB2).toBe(
      atlasBeforePaneB2,
    );
    expect(layerAPresented).toBe(0);
    expect(queryCount).toBe(1);
    const shotBWithB2 = await shoot(layerB.container);
    expect(ink(shotBWithB2, { x: 20, y: 88, width: 80, height: 40 }, layerB.container, RED)).toBe(
      inkBAfterFont,
    );
  });

  test("parks a hidden surface on a 1x1 canvas while preserving pane SABs and Kitty textures, ignores layout growth while parked, and restores full pixels and chrome in one synchronous submission", async (context) => {
    if (skip) return context.skip(skip);
    const { gpu, surface, container, a } = await mountSurface(backend);
    const chosenBackend = await gpu.backend;
    const dpr = window.devicePixelRatio || 1;
    const clip = { x: 20, y: 60, width: 200, height: 100 };
    const origin = { x: 8, y: 8 };

    // Pack a 4-cell x 1-row magenta Kitty placement at (col=4, row=1).
    const kittyPlacement = Uint32Array.of(
      7, // image id
      1, // generation
      4, // col
      1, // row
      0, // x_offset
      0, // y_offset
      Math.round(4 * CELL.width * dpr), // width (device px)
      Math.round(CELL.height * dpr), // height (device px)
      0, // source_x
      0, // source_y
      1, // source_width
      1, // source_height
      1, // z >= 0 (above cells)
      0, // unused slot
      1, // image_width
      1, // image_height
    );
    const initialFrame = a.writer.publish(
      { ...frame(["parked 1", "kitty   "]), placements: kittyPlacement },
      "",
    );
    a.renderer.putKittyImage({
      image: 7,
      generation: 1,
      frame: initialFrame,
      width: 1,
      height: 1,
      imageWidth: 1,
      imageHeight: 1,
      rgba: Uint8Array.of(255, 0, 255, 255),
    });

    surface.setChromeTokens(CHROME_TOKENS);
    const titleBars = [{ rect: { x: 20, y: 20, width: 200, height: 40 }, chrome: TITLE_BAR }];

    let seq = surface.layout({
      width: 600,
      height: 300,
      panes: [{ renderer: a.renderer, clip, origin }],
      titleBars,
    });
    await expect.poll(() => a.renderer.readText()).toBe("parked 1\nkitty");
    await surface.whenPresented(seq);
    await expect
      .poll(async () => {
        const shot = await shoot(container);
        return (
          near(rgbAt(shot, 150, 26, container), 0x2a3b4c) &&
          near(rgbAt(shot, 88, 98, container), 0xff00ff)
        );
      })
      .toBe(true);

    const oldCanvas = container.querySelector<HTMLCanvasElement>("canvas[data-terminal-surface]");
    expect(oldCanvas).not.toBeNull();

    // Park the surface (simulating a workbench layer moving to `hidden`).
    surface.setParked(true);
    const expectedParkedCanvasSize = chosenBackend === "webgpu" ? 0 : 1;
    expect(container.querySelectorAll("canvas[data-terminal-surface]")).toHaveLength(0);
    expect(oldCanvas?.width).toBe(expectedParkedCanvasSize);
    expect(oldCanvas?.height).toBe(expectedParkedCanvasSize);

    // While parked, window expansion / layout calls and SAB updates must NOT allocate a full-size canvas or submit frames.
    const parkedDraws = countDraws();
    try {
      surface.layout({
        width: 1100,
        height: 700,
        panes: [{ renderer: a.renderer, clip, origin }],
      });
      a.writer.publish({ ...frame(["resumed!", "kitty   "]), placements: kittyPlacement }, "");
      await expect.poll(() => a.renderer.readText()).toBe("resumed!\nkitty");
      await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 40)));
      expect(parkedDraws.count).toBe(0);
      expect(container.querySelectorAll("canvas[data-terminal-surface]")).toHaveLength(0);
      expect(oldCanvas?.width).toBe(expectedParkedCanvasSize);
      expect(oldCanvas?.height).toBe(expectedParkedCanvasSize);
    } finally {
      parkedDraws.restore();
    }

    // Synchronous unpark + native chrome + layout must submit in the exact same call stack (1 submit on WebGPU) with preserved Kitty pixels.
    const resumeDraws = countDraws();
    try {
      surface.setParked(false);
      seq = surface.layout({
        width: 600,
        height: 300,
        panes: [{ renderer: a.renderer, clip, origin }],
        titleBars,
      });
      expect(resumeDraws.count).toBeGreaterThan(0);
      expect(chosenBackend === "webgpu" ? resumeDraws.count : 1).toBe(1);
    } finally {
      resumeDraws.restore();
    }

    const resumedCanvas = container.querySelector<HTMLCanvasElement>(
      "canvas[data-terminal-surface]",
    );
    expect(resumedCanvas?.style.width).toBe("768px");
    expect(resumedCanvas?.style.height).toBe("512px");
    expect(resumedCanvas?.width).toBe(Math.round(768 * dpr));
    expect(resumedCanvas?.height).toBe(Math.round(512 * dpr));

    await surface.whenPresented(seq);
    await expect
      .poll(async () => {
        const shot = await shoot(container);
        return (
          near(rgbAt(shot, 150, 26, container), 0x2a3b4c) &&
          near(rgbAt(shot, 88, 98, container), 0xff00ff) &&
          ink(shot, { x: 28, y: 68, width: 70, height: 20 }, container, RED) > 25
        );
      })
      .toBe(true);

    // Also verify cold-parked initialization: a surface parked on mount before any layout still opens its panes + Kitty textures on 1x1 and presents on first unpark.
    const coldContainer = document.createElement("div");
    Object.assign(coldContainer.style, {
      position: "fixed",
      left: "0",
      top: "180px",
      width: "300px",
      height: "160px",
      background: "#ffffff",
    });
    document.body.append(coldContainer);
    registerCleanup(() => coldContainer.remove());
    const coldSurface = gpu.createSurface();
    registerCleanup(() => coldSurface.dispose());
    coldSurface.attach(coldContainer);
    coldSurface.setParked(true);

    const coldSlot = document.createElement("div");
    coldContainer.append(coldSlot);
    const coldPane = coldSurface.createRenderer({ report: true });
    registerCleanup(() => coldPane.dispose());
    coldPane.attach(coldSlot);
    coldPane.configure(look(BLUE));
    const coldWriter = new ScreenWriter(COLS, ROWS);
    const coldFrame = coldWriter.publish(
      { ...frame(["cold ok ", "kitty 2 "]), placements: kittyPlacement },
      "",
    );
    coldPane.attachScreen(coldWriter.buffer);
    coldPane.putKittyImage({
      image: 7,
      generation: 1,
      frame: coldFrame,
      width: 1,
      height: 1,
      imageWidth: 1,
      imageHeight: 1,
      rgba: Uint8Array.of(255, 0, 255, 255),
    });

    expect(await coldPane.status).toEqual({ kind: "ready" });
    await expect.poll(() => coldPane.readText()).toBe("cold ok\nkitty 2");
    expect(coldContainer.querySelectorAll("canvas[data-terminal-surface]")).toHaveLength(0);

    coldSurface.setParked(false);
    const coldSeq = coldSurface.layout({
      width: 300,
      height: 160,
      panes: [{ renderer: coldPane, clip: { x: 12, y: 12, width: 200, height: 100 }, origin }],
    });
    await coldSurface.whenPresented(coldSeq);
    await expect
      .poll(async () => {
        const shot = await shoot(coldContainer);
        return (
          near(rgbAt(shot, 80, 50, coldContainer), 0xff00ff) &&
          ink(shot, { x: 20, y: 20, width: 65, height: 20 }, coldContainer, BLUE) > 20
        );
      })
      .toBe(true);
  });
});
