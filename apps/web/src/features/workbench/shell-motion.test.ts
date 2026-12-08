import { MOTION_SPRING } from "@sigo/design-tokens";
import { describe, expect, test, vi } from "vitest";

import { resizeChromeSnapshot, type ChromeSnapshot } from "./canvas-chrome.ts";
import {
  FILES_DEFAULT_WIDTH,
  FILES_MIN_WIDTH,
  SIDEBAR_DEFAULT_WIDTH,
  ShellMotionController,
  railChoreography,
  readStoredFilesRailWidth,
  stepSpring,
  writeStoredFilesRailWidth,
  type ShellFrameGeometry,
  type ShellStageObserver,
} from "./shell-motion.ts";

function installRafQueue() {
  let nextId = 1;
  let now = 0;
  const callbacks = new Map<number, FrameRequestCallback>();
  const raf = vi
    .spyOn(window, "requestAnimationFrame")
    .mockImplementation((callback: FrameRequestCallback) => {
      const id = nextId++;
      callbacks.set(id, callback);
      return id;
    });
  const caf = vi.spyOn(window, "cancelAnimationFrame").mockImplementation((id: number) => {
    callbacks.delete(id);
  });

  function stepFrame(dtMs = 16): boolean {
    now += dtMs;
    const pending = Array.from(callbacks.entries());
    callbacks.clear();
    for (const [, cb] of pending) cb(now);
    return callbacks.size > 0;
  }

  function runToSettle(maxFrames = 120, dtMs = 16): number {
    let frames = 0;
    while (callbacks.size > 0 && frames < maxFrames) {
      stepFrame(dtMs);
      frames += 1;
    }
    return frames;
  }

  return {
    stepFrame,
    runToSettle,
    restore() {
      raf.mockRestore();
      caf.mockRestore();
    },
  };
}

function createMockShell(width = 1440, height = 900): HTMLDivElement {
  const el = document.createElement("div");
  vi.spyOn(el, "getBoundingClientRect").mockReturnValue({
    x: 0,
    y: 0,
    left: 0,
    top: 0,
    right: width,
    bottom: height,
    width,
    height,
    toJSON: () => ({}),
  });
  return el;
}

describe("ShellMotionController physics and choreography", () => {
  test("design-token railEnter (~240ms) and railExit (~185ms) settle cleanly within budget without overshoot", () => {
    const enterState = { position: 0, velocity: 0, target: FILES_DEFAULT_WIDTH };
    let enterMs = 0;
    let maxEnterPos = 0;
    while (!stepSpring(enterState, 0.008, MOTION_SPRING.railEnter)) {
      enterMs += 8;
      maxEnterPos = Math.max(maxEnterPos, enterState.position);
      if (enterMs > 1000) break;
    }
    expect(enterState.position).toBe(FILES_DEFAULT_WIDTH);
    expect(maxEnterPos).toBeLessThanOrEqual(FILES_DEFAULT_WIDTH * 1.01);
    expect(enterMs).toBeGreaterThanOrEqual(190);
    expect(enterMs).toBeLessThanOrEqual(300);

    const exitState = { position: FILES_DEFAULT_WIDTH, velocity: 0, target: 0 };
    let exitMs = 0;
    while (!stepSpring(exitState, 0.008, MOTION_SPRING.railExit)) {
      exitMs += 8;
      if (exitMs > 1000) break;
    }
    expect(exitState.position).toBe(0);
    expect(exitMs).toBeGreaterThanOrEqual(140);
    expect(exitMs).toBeLessThanOrEqual(230);
    expect(exitMs).toBeLessThan(enterMs);
  });

  test("asymmetric choreography delays enter fade-in and accelerates exit fade-out", () => {
    const earlyEnter = railChoreography(0.1, true, "right", false);
    expect(earlyEnter.opacity).toBe(0);
    expect(earlyEnter.shiftPx).toBeGreaterThan(0);

    const settledEnter = railChoreography(1, true, "right", false);
    expect(settledEnter.opacity).toBe(1);
    expect(settledEnter.shiftPx).toBe(0);

    const midExit = railChoreography(0.5, false, "right", false);
    expect(midExit.opacity).toBe(0);
    expect(midExit.shiftPx).toBeGreaterThan(0);

    const leftEnter = railChoreography(0.2, true, "left", false);
    expect(leftEnter.shiftPx).toBeLessThan(0);
  });

  test("drives left and right rails concurrently, preserves mid-flight interruption, and updates max width", () => {
    const raf = installRafQueue();
    try {
      const shell = createMockShell(1440, 900);
      const controller = new ShellMotionController({
        leftOpen: true,
        rightOpen: false,
        rightWidth: FILES_DEFAULT_WIDTH,
        isReducedMotion: () => false,
        isNarrowViewport: () => false,
      });
      controller.attach(shell);

      const frames: ShellFrameGeometry[] = [];
      const stage: ShellStageObserver = {
        beginShellMotion: vi.fn(),
        ensureShellMaxWidth: vi.fn(),
        syncShellFrame: vi.fn((frame) => frames.push(frame)),
        endShellMotion: vi.fn(),
      };
      controller.registerStage(stage);

      controller.setOpen("right", true);
      expect(controller.getSnapshot().right.phase).toBe("expanding");
      expect(stage.beginShellMotion).toHaveBeenCalledTimes(1);

      raf.stepFrame(16);
      raf.stepFrame(16);
      const midRightWidth = controller.getCurrentFrame().rightVisualWidth;
      expect(midRightWidth).toBeGreaterThan(20);
      expect(midRightWidth).toBeLessThan(FILES_DEFAULT_WIDTH);

      // Interrupt by closing right and collapsing left: must raise pre-allocated max width to 1440.
      controller.setOpen("right", false);
      controller.setOpen("left", false);
      expect(stage.beginShellMotion).toHaveBeenCalledTimes(1);
      expect(stage.ensureShellMaxWidth).toHaveBeenCalledWith(1440);

      const remainingFrames = raf.runToSettle();
      expect(remainingFrames).toBeGreaterThan(2);
      expect(remainingFrames).toBeLessThan(40);
      expect(controller.getSnapshot().right.phase).toBe("collapsed");
      expect(controller.getSnapshot().left.phase).toBe("collapsed");
      expect(stage.endShellMotion).toHaveBeenCalledTimes(1);
      expect(frames.at(-1)?.mainWidth).toBe(1440);

      controller.dispose();
    } finally {
      raf.restore();
    }
  });

  test("drag-to-resize pre-allocates full shrink range, persists width, and snaps closed below threshold", () => {
    const raf = installRafQueue();
    try {
      window.localStorage.removeItem("sigo:files-rail-width");
      const shell = createMockShell(1440, 900);
      const controller = new ShellMotionController({
        leftOpen: true,
        rightOpen: true,
        rightWidth: FILES_DEFAULT_WIDTH,
        isReducedMotion: () => false,
        isNarrowViewport: () => false,
      });
      controller.attach(shell);

      const stage: ShellStageObserver = {
        beginShellMotion: vi.fn(),
        ensureShellMaxWidth: vi.fn(),
        syncShellFrame: vi.fn(),
        endShellMotion: vi.fn(),
      };
      controller.registerStage(stage);

      controller.startRightDrag(1152, 100);
      // Pre-allocated for full possible pull-to-close (1440 - 264 = 1176) on frame 0.
      expect(stage.beginShellMotion).toHaveBeenCalledWith(
        1440 - SIDEBAR_DEFAULT_WIDTH,
        expect.any(Object),
      );
      controller.moveRightDrag(1092, 116);
      expect(controller.getCurrentFrame().rightVisualWidth).toBe(FILES_DEFAULT_WIDTH + 60);
      const wideResult = controller.endRightDrag(false);
      expect(wideResult.shouldClose).toBe(false);
      expect(wideResult.width).toBe(FILES_DEFAULT_WIDTH + 60);
      expect(readStoredFilesRailWidth()).toBe(FILES_DEFAULT_WIDTH + 60);

      controller.startRightDrag(1092, 200);
      controller.moveRightDrag(1360, 220);
      const closeResult = controller.endRightDrag(false);
      expect(closeResult.shouldClose).toBe(true);
      raf.runToSettle();
      expect(controller.getSnapshot().right.phase).toBe("collapsed");

      controller.dispose();
    } finally {
      raf.restore();
    }
  });

  test("overlay mode keeps full width during drag without snapping to minimum and switches cleanly", () => {
    const shell = createMockShell(840, 900);
    const controller = new ShellMotionController({
      leftOpen: true,
      rightOpen: true,
      rightWidth: 288,
      isReducedMotion: () => true,
      isNarrowViewport: () => false,
    });
    controller.attach(shell);
    expect(controller.getSnapshot().right.overlay).toBe(true);
    expect(controller.getCurrentFrame().rightLayoutWidth).toBe(0);
    expect(controller.getCurrentFrame().rightVisualWidth).toBe(288);
    expect(controller.getCurrentFrame().mainWidth).toBe(840 - SIDEBAR_DEFAULT_WIDTH);

    // Dragging 1px wider in overlay mode must grow to 289px, never snap down to 220px.
    controller.startRightDrag(552, 100);
    controller.moveRightDrag(551, 116);
    expect(controller.getCurrentFrame().rightVisualWidth).toBe(289);
    controller.endRightDrag(false);

    controller.setOpen("left", false);
    expect(controller.getSnapshot().right.overlay).toBe(false);
    expect(controller.getCurrentFrame().rightLayoutWidth).toBe(289);
    controller.dispose();
  });

  test("keyboard resize and StrictMode pause/resume work cleanly", () => {
    const raf = installRafQueue();
    try {
      const shell = createMockShell(1440, 900);
      const controller = new ShellMotionController({
        leftOpen: true,
        rightOpen: true,
        rightWidth: 288,
        isReducedMotion: () => false,
        isNarrowViewport: () => false,
      });
      controller.attach(shell);

      // Pause (as in StrictMode cleanup) must not permanently kill the controller.
      controller.pause();
      const target = controller.resizeRightByKeyboard(320);
      expect(target).toBe(320);
      raf.runToSettle();
      expect(controller.getCurrentFrame().rightVisualWidth).toBe(320);
      expect(readStoredFilesRailWidth()).toBe(320);

      controller.dispose();
    } finally {
      raf.restore();
    }
  });

  test("validates persisted Files rail width from localStorage", () => {
    window.localStorage.setItem("sigo:files-rail-width", "not-a-number");
    window.dispatchEvent(new StorageEvent("storage", { key: "sigo:files-rail-width" }));
    expect(readStoredFilesRailWidth()).toBe(FILES_DEFAULT_WIDTH);
    writeStoredFilesRailWidth(100);
    expect(readStoredFilesRailWidth()).toBe(FILES_MIN_WIDTH);
    window.localStorage.removeItem("sigo:files-rail-width");
  });
});

describe("resizeChromeSnapshot", () => {
  test("shifts right-anchored chrome by width delta while preserving left-anchored ink", () => {
    const base: ChromeSnapshot = {
      width: 600,
      height: 32,
      offsetX: 0,
      offsetY: 0,
      ops: [
        {
          kind: "backdrop",
          width: 600,
          height: 32,
          radius: 10,
          fill: "#111",
          rule: "#222",
          ruleWidth: 1,
        },
        {
          kind: "text",
          text: "agy",
          x: 32,
          top: 8,
          right: 520,
          ellipsis: true,
          font: "13px sans-serif",
          letterSpacing: "0px",
          color: "#fff",
          alpha: 1,
          anchor: "left",
        },
        {
          kind: "svg",
          x: 572,
          y: 8,
          scale: 1,
          shapes: [],
          alpha: 1,
          anchor: "right",
        },
      ],
    };

    const shrunk = resizeChromeSnapshot(base, 450);
    expect(shrunk.width).toBe(450);
    expect(shrunk.ops[0]).toMatchObject({ kind: "backdrop", width: 450 });
    expect(shrunk.ops[1]).toMatchObject({ kind: "text", x: 32, right: 370 });
    expect(shrunk.ops[2]).toMatchObject({ kind: "svg", x: 422 });
  });
});
