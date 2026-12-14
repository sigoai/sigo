import { MOTION_SPRING } from "@sigo/design-tokens";
import { describe, expect, test, vi } from "vitest";

import {
  RIGHT_RAIL_PROFILES,
  SIDEBAR_DEFAULT_WIDTH,
  ShellMotionController,
  clampRightRailWidth,
  railChoreography,
  readStoredRightRailWidth,
  stepSpring,
  writeStoredRightRailWidth,
  type ShellFrameGeometry,
  type ShellStageObserver,
} from "./shell-motion.ts";

const FILES_DEFAULT_WIDTH = RIGHT_RAIL_PROFILES.files.defaultWidth;
const FILES_MIN_WIDTH = RIGHT_RAIL_PROFILES.files.minWidth;
const BOT_HOME_DEFAULT_WIDTH = RIGHT_RAIL_PROFILES["bot-home"].defaultWidth;
const BOT_HOME_MIN_WIDTH = RIGHT_RAIL_PROFILES["bot-home"].minWidth;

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
      expect(readStoredRightRailWidth("files")).toBe(FILES_DEFAULT_WIDTH + 60);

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
      expect(readStoredRightRailWidth("files")).toBe(320);

      controller.dispose();
    } finally {
      raf.restore();
    }
  });

  test("validates and isolates persisted widths per right-rail profile", () => {
    window.localStorage.setItem("sigo:files-rail-width", "not-a-number");
    window.dispatchEvent(new StorageEvent("storage", { key: "sigo:files-rail-width" }));
    expect(readStoredRightRailWidth("files")).toBe(FILES_DEFAULT_WIDTH);

    window.localStorage.setItem("sigo:bot-home-rail-width", "not-a-number");
    window.dispatchEvent(new StorageEvent("storage", { key: "sigo:bot-home-rail-width" }));
    expect(readStoredRightRailWidth("bot-home")).toBe(BOT_HOME_DEFAULT_WIDTH);

    writeStoredRightRailWidth("files", 100);
    expect(readStoredRightRailWidth("files")).toBe(FILES_MIN_WIDTH);
    expect(readStoredRightRailWidth("bot-home")).toBe(BOT_HOME_DEFAULT_WIDTH);

    writeStoredRightRailWidth("bot-home", 100);
    expect(readStoredRightRailWidth("bot-home")).toBe(BOT_HOME_MIN_WIDTH);
    expect(readStoredRightRailWidth("files")).toBe(FILES_MIN_WIDTH);

    expect(clampRightRailWidth("files", 999)).toBe(480);
    expect(clampRightRailWidth("bot-home", 999)).toBe(480);

    window.localStorage.removeItem("sigo:files-rail-width");
    window.localStorage.removeItem("sigo:bot-home-rail-width");
  });

  test("snaps immediately across right-rail profiles while animating in-view toggles and writing generic CSS vars", () => {
    const raf = installRafQueue();
    try {
      window.localStorage.removeItem("sigo:files-rail-width");
      window.localStorage.removeItem("sigo:bot-home-rail-width");
      writeStoredRightRailWidth("files", 300);
      writeStoredRightRailWidth("bot-home", 380);

      const shell = createMockShell(1440, 900);
      const controller = new ShellMotionController({
        leftOpen: true,
        rightOpen: true,
        rightProfile: "files",
        isReducedMotion: () => false,
        isNarrowViewport: () => false,
      });
      controller.attach(shell);

      const frames: ShellFrameGeometry[] = [];
      controller.subscribeFrame((frame) => frames.push(frame));

      expect(controller.getSnapshot().rightProfile).toBe("files");
      expect(controller.getCurrentFrame().rightVisualWidth).toBe(300);
      expect(shell.style.getPropertyValue("--shell-right-width")).toBe("300px");
      expect(shell.style.getPropertyValue("--shell-right-visual")).toBe("300.00px");
      // Mirrored on the root for the Toaster, which mounts outside the shell.
      expect(document.documentElement.style.getPropertyValue("--shell-right-visual")).toBe(
        "300.00px",
      );
      expect(shell.style.getPropertyValue("--shell-right-opacity")).toBe("1.0000");
      expect(shell.style.getPropertyValue("--shell-right-shift")).toBe("0.00px");
      expect(shell.style.getPropertyValue("--shell-files-width")).toBe("");

      // Switch to bot-home while open: snaps immediately to 380px with zero rAF frames.
      controller.setRightProfile("bot-home", true);
      expect(controller.getSnapshot().rightProfile).toBe("bot-home");
      expect(controller.getSnapshot().right.phase).toBe("expanded");
      expect(controller.getSnapshot().animating).toBe(false);
      expect(controller.getCurrentFrame().rightVisualWidth).toBe(380);
      expect(shell.style.getPropertyValue("--shell-right-width")).toBe("380px");
      expect(frames.at(-1)?.rightVisualWidth).toBe(380);

      // Resizing bot-home enforces [280, 480] and does not disturb files width.
      expect(controller.resizeRightByKeyboard(250)).toBe(280);
      raf.runToSettle();
      expect(readStoredRightRailWidth("bot-home")).toBe(280);
      expect(readStoredRightRailWidth("files")).toBe(300);

      // Same-profile toggle still animates via spring.
      controller.setRightProfile("bot-home", false);
      expect(controller.getSnapshot().right.phase).toBe("collapsing");
      expect(controller.getSnapshot().animating).toBe(true);
      raf.stepFrame(16);

      // Switching to none mid-flight snaps right rail closed immediately and stops motion.
      controller.setRightProfile("none", false);
      expect(controller.getSnapshot().rightProfile).toBe("none");
      expect(controller.getSnapshot().right.open).toBe(false);
      expect(controller.getSnapshot().right.phase).toBe("collapsed");
      expect(controller.getSnapshot().animating).toBe(false);
      expect(controller.getCurrentFrame().rightVisualWidth).toBe(0);
      expect(shell.style.getPropertyValue("--shell-right")).toBe("0.00px");

      // Returning to files snaps straight back to saved 300px width without animating.
      controller.setRightProfile("files", true);
      expect(controller.getSnapshot().rightProfile).toBe("files");
      expect(controller.getSnapshot().right.phase).toBe("expanded");
      expect(controller.getSnapshot().animating).toBe(false);
      expect(controller.getCurrentFrame().rightVisualWidth).toBe(300);

      controller.dispose();
    } finally {
      window.localStorage.removeItem("sigo:files-rail-width");
      window.localStorage.removeItem("sigo:bot-home-rail-width");
      raf.restore();
    }
  });

  test("snapping right profile preserves an active left sidebar spring animation", () => {
    const raf = installRafQueue();
    try {
      const shell = createMockShell(1440, 900);
      const controller = new ShellMotionController({
        leftOpen: true,
        rightOpen: true,
        rightProfile: "files",
        rightWidth: 288,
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

      controller.setOpen("left", false);
      raf.stepFrame(16);
      expect(controller.getSnapshot().left.phase).toBe("collapsing");

      // Switch right profile to none while left is still collapsing.
      controller.setRightProfile("none", false);
      expect(controller.getSnapshot().right.phase).toBe("collapsed");
      expect(controller.getSnapshot().left.phase).toBe("collapsing");
      expect(controller.getSnapshot().animating).toBe(true);
      expect(stage.endShellMotion).not.toHaveBeenCalled();

      raf.runToSettle();
      expect(controller.getSnapshot().left.phase).toBe("collapsed");
      expect(stage.endShellMotion).toHaveBeenCalledTimes(1);

      controller.dispose();
    } finally {
      raf.restore();
    }
  });

  test("enables overlay mode at <=720px, clamps visual width to min(fullWidth, max(240, shellWidth - 48)), and preserves fullWidth across resize", () => {
    let viewportWidth = 1280;
    let narrow = false;
    const shell = document.createElement("div");
    vi.spyOn(shell, "getBoundingClientRect").mockImplementation(() => ({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: viewportWidth,
      bottom: 900,
      width: viewportWidth,
      height: 900,
      toJSON: () => ({}),
    }));

    const controller = new ShellMotionController({
      leftOpen: false,
      rightOpen: true,
      rightProfile: "bot-home",
      rightWidth: 340,
      isReducedMotion: () => true,
      isNarrowViewport: () => narrow,
    });
    controller.attach(shell);

    // Wide desktop starts in push mode at full 340px.
    expect(controller.getSnapshot().right.overlay).toBe(false);
    expect(controller.getSnapshot().narrow).toBe(false);
    expect(controller.getCurrentFrame().rightLayoutWidth).toBe(340);
    expect(controller.getCurrentFrame().rightVisualWidth).toBe(340);

    // Resize to 360px (<=720px): overlay activates and clamps to 360 - 48 = 312px while keeping fullWidth = 340.
    viewportWidth = 360;
    narrow = true;
    controller.handleViewportChange();
    expect(controller.getSnapshot().right.overlay).toBe(true);
    expect(controller.getSnapshot().narrow).toBe(true);
    expect(controller.getSnapshot().right.fullWidth).toBe(340);
    expect(controller.getCurrentFrame().rightLayoutWidth).toBe(0);
    expect(controller.getCurrentFrame().rightVisualWidth).toBe(312);
    expect(shell.style.getPropertyValue("--shell-right")).toBe("0.00px");
    expect(shell.style.getPropertyValue("--shell-right-width")).toBe("312px");
    expect(shell.style.getPropertyValue("--shell-right-visual")).toBe("312.00px");
    expect(shell.style.getPropertyValue("--shell-right-opacity")).toBe("1.0000");

    // Drag-resize is disabled at <=720px.
    controller.startRightDrag(48, 100);
    expect(controller.getSnapshot().dragging).toBe(false);

    // Very narrow 260px viewport enforces the 240px floor.
    viewportWidth = 260;
    controller.handleViewportChange();
    expect(controller.getCurrentFrame().rightVisualWidth).toBe(240);
    expect(shell.style.getPropertyValue("--shell-right-width")).toBe("240px");

    // Even when 600 - 0 - 220 >= MIN_STAGE_WIDTH_FOR_PUSH, <=720px remains in overlay mode.
    viewportWidth = 600;
    controller.setRightProfile("files", true, 220);
    expect(controller.getSnapshot().right.overlay).toBe(true);
    expect(controller.getCurrentFrame().rightLayoutWidth).toBe(0);
    expect(controller.getCurrentFrame().rightVisualWidth).toBe(220);

    // Profile "none" disables overlay even at <=720px.
    controller.setRightProfile("none", false);
    expect(controller.getSnapshot().right.overlay).toBe(false);
    expect(controller.getCurrentFrame().rightVisualWidth).toBe(0);

    // Returning to wide desktop restores bot-home's remembered 340px width in push mode.
    viewportWidth = 1280;
    narrow = false;
    controller.handleViewportChange();
    controller.setRightProfile("bot-home", true);
    expect(controller.getSnapshot().right.overlay).toBe(false);
    expect(controller.getSnapshot().narrow).toBe(false);
    expect(controller.getCurrentFrame().rightLayoutWidth).toBe(340);
    expect(controller.getCurrentFrame().rightVisualWidth).toBe(340);

    controller.dispose();
  });

  test("preserves drag-resize and fling-to-close in >720px medium-narrow overlay and settles immediately under reduced motion", () => {
    const raf = installRafQueue();
    try {
      window.localStorage.removeItem("sigo:files-rail-width");
      // Medium-narrow overlay (>720px): drag-resize and fling-to-close both work.
      const mediumShell = createMockShell(840, 900);
      const medium = new ShellMotionController({
        leftOpen: true,
        rightOpen: true,
        rightProfile: "files",
        rightWidth: 288,
        isReducedMotion: () => false,
        isNarrowViewport: () => false,
      });
      medium.attach(mediumShell);
      expect(medium.getSnapshot().right.overlay).toBe(true);
      expect(medium.getSnapshot().narrow).toBe(false);

      // Fling right fast (>500px/s) while still above snap-close width (140px) triggers fling-to-close.
      medium.startRightDrag(552, 100);
      medium.moveRightDrag(620, 120); // -68px in 20ms => ~ -2040px/s, width ~220px (>140px)
      const fling = medium.endRightDrag(false);
      expect(fling.shouldClose).toBe(true);
      expect(medium.getSnapshot().right.phase).toBe("collapsing");
      raf.runToSettle();
      expect(medium.getSnapshot().right.phase).toBe("collapsed");
      medium.dispose();

      // Default motion on <=720px animates right-rail overlay smoothly to clamped 312px while left sidebar settles immediately.
      const narrowShell = createMockShell(360, 800);
      const narrowAnimated = new ShellMotionController({
        leftOpen: true,
        rightOpen: false,
        rightProfile: "bot-home",
        rightWidth: 340,
        isReducedMotion: () => false,
        isNarrowViewport: () => true,
      });
      narrowAnimated.attach(narrowShell);
      narrowAnimated.setOpen("left", false);
      expect(narrowAnimated.getSnapshot().left.phase).toBe("collapsed");

      narrowAnimated.setOpen("right", true);
      expect(narrowAnimated.getSnapshot().right.overlay).toBe(true);
      expect(narrowAnimated.getSnapshot().right.phase).toBe("expanding");
      raf.runToSettle();
      expect(narrowAnimated.getSnapshot().right.phase).toBe("expanded");
      expect(narrowAnimated.getCurrentFrame().rightVisualWidth).toBe(312);
      narrowAnimated.dispose();

      // prefers-reduced-motion settles instantaneously (0 frames) in push (1440px), medium-narrow overlay (840px), and <=720px overlay (360px).
      for (const [width, narrowFlag, expectedOpenWidth, expectedOverlay] of [
        [1440, false, 340, false],
        [840, false, 340, true],
        [360, true, 312, true],
      ] as const) {
        const reducedShell = createMockShell(width, 900);
        const reduced = new ShellMotionController({
          leftOpen: true,
          rightOpen: false,
          rightProfile: "bot-home",
          rightWidth: 340,
          isReducedMotion: () => true,
          isNarrowViewport: () => narrowFlag,
        });
        reduced.attach(reducedShell);
        reduced.setOpen("right", true);
        expect(reduced.getSnapshot().right.overlay).toBe(expectedOverlay);
        expect(reduced.getSnapshot().right.phase).toBe("expanded");
        expect(reduced.getSnapshot().animating).toBe(false);
        expect(reduced.getCurrentFrame().rightVisualWidth).toBe(expectedOpenWidth);

        reduced.setOpen("right", false);
        expect(reduced.getSnapshot().right.phase).toBe("collapsed");
        expect(reduced.getSnapshot().animating).toBe(false);
        expect(reduced.getCurrentFrame().rightVisualWidth).toBe(0);
        reduced.dispose();
      }
    } finally {
      window.localStorage.removeItem("sigo:files-rail-width");
      raf.restore();
    }
  });
});
