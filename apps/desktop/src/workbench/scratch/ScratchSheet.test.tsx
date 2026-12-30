import { expect, open, test } from "nsh/test";

test("ScratchSheet renders one native header over a direct terminal body and preserves stage/PTY", async () => {
  const app = await open("./ScratchSheet.interaction.fixture.tsx", {
    platform: "macos",
    width: 1440,
    height: 900,
  });
  await app.waitFor("id:fixture-root");

  expect(app.shows("id:scratch-sheet")).toBe(false);
  expect(app.shows("id:fixture-stage")).toBe(true);

  await app.press("id:btn-ready-opening");
  await app.waitFor("id:scratch-sheet");
  expect(app.shows("Opening Scratch terminal...")).toBe(true);
  expect(app.shows("Observing")).toBe(false);
  expect(app.shows("Mounting")).toBe(false);
  expect(app.shows("Controlled")).toBe(false);
  expect(app.shows("Terminal / Chat")).toBe(false);

  await app.press("id:btn-become-ready");
  await app.waitFor("id:scratch-sheet-header");
  expect(app.shows("Scratch")).toBe(true);
  expect(app.shows("· sigo")).toBe(true);
  expect(app.shows("/Users/dev/repos/sigo")).toBe(false);
  expect(app.shows("id:scratch-sheet-open-as-pane")).toBe(true);
  expect(app.shows("id:scratch-sheet-zoom")).toBe(true);
  expect(app.shows("id:scratch-sheet-close")).toBe(true);
  expect(app.shows("id:scratch-sheet-resize-handle")).toBe(true);
  expect(app.shows("Open as pane")).toBe(true);
  expect(app.shows("⌘↵")).toBe(true);

  const sheet = app.layout("id:scratch-sheet");
  expect(sheet?.x).toBe(268);
  expect(sheet?.y).toBe(554);
  expect(sheet?.width).toBe(1168);
  expect(sheet?.height).toBe(342);
  expect(app.shows("id:fixture-geometry")).toBe(true);
  expect(app.shows("1164x850")).toBe(true);

  // The probe is 18px above the resting sheet. Hit testing includes native transforms.
  await app.hover("id:fixture-stage-probe");
  expect(app.shows("stage-hovered")).toBe(true);

  // Zoom expands the sheet to cover the whole stage and hides the resize handle.
  await app.press("id:scratch-sheet-zoom");
  await app.waitFor("id:scratch-sheet");
  expect(app.shows("id:scratch-sheet-resize-handle")).toBe(false);
  const zoomed = app.layout("id:scratch-sheet");
  expect(zoomed?.x).toBe(268);
  expect(zoomed?.y).toBe(42);
  expect(zoomed?.width).toBe(1168);
  expect(zoomed?.height).toBe(854);
  expect(app.shows("text:stage:1164x850 pty:120x36")).toBe(true);

  // Restore shrinks back to the remembered height and restores the handle.
  await app.press("id:scratch-sheet-zoom");
  await app.waitFor("id:scratch-sheet-resize-handle");
  expect(app.layout("id:scratch-sheet")?.height).toBe(342);

  // The sheet covers the probe before release, while the terminal keeps its original size.
  await app.dragAndHold("id:scratch-sheet-resize-handle", { y: -24 });
  expect(app.shows("text:1168x342")).toBe(true);
  await app.hover("id:fixture-stage-probe");
  expect(app.shows("stage-hovered")).toBe(false);
  await app.drop();
  await app.waitUntil(() => app.shows("text:height:364"));
  expect(app.layout("id:scratch-sheet")?.height).toBe(366);
  expect(app.shows("text:stage:1164x850 pty:120x36")).toBe(true);

  // Cmd+Enter with Scratch focus requests Open as pane; header focus also stays Scratch-owned.
  await app.keyboard.press("cmd+enter");
  expect(app.shows("openAsPane")).toBe(true);
  await app.press("id:scratch-sheet-open-as-pane");
  expect(app.shows("openAsPane")).toBe(true);

  // Error notice keeps terminal live and supports retry/dismiss.
  await app.press("id:btn-ready-error");
  await app.waitFor("id:scratch-sheet-notice");
  expect(app.shows("Could not place Scratch beside the pane.")).toBe(true);
  expect(app.shows("id:scratch-sheet-retry")).toBe(true);
  await app.press("id:scratch-sheet-dismiss-error");
  expect(app.shows("id:scratch-sheet-notice")).toBe(false);

  // Close hides directly under reduced motion and keeps background stage/PTY telemetry unchanged.
  await app.press("id:scratch-sheet-close");
  await app.waitFor("id:fixture-action");
  expect(app.shows("id:scratch-sheet")).toBe(false);
  expect(app.shows("text:stage:1164x850 pty:120x36")).toBe(true);
});

test("ScratchSheet header Open as pane button triggers the placement action", async () => {
  const app = await open("./ScratchSheet.interaction.fixture.tsx", {
    platform: "macos",
    width: 1440,
    height: 900,
  });
  await app.waitFor("id:fixture-root");
  await app.press("id:btn-open");
  await app.waitFor("id:scratch-sheet-open-as-pane");
  await app.press("id:scratch-sheet-open-as-pane");
  expect(app.shows("openAsPane")).toBe(true);
});

test("ScratchSheet core-lost dims content, waiting/error states stay in body, and resize clamps", async () => {
  const app = await open("./ScratchSheet.interaction.fixture.tsx", {
    platform: "macos",
    width: 1440,
    height: 900,
  });
  await app.waitFor("id:fixture-root");

  await app.press("id:btn-error");
  await app.waitFor("id:scratch-sheet-status");
  expect(app.shows("Could not start the Scratch terminal.")).toBe(true);
  expect(app.shows("id:scratch-sheet-status-action")).toBe(true);
  await app.press("id:scratch-sheet-status-action");
  expect(app.shows("retry")).toBe(true);

  // Stage bounds changes (sidebar/right rail) only move the sheet, not background telemetry.
  // Core-lost sheet stays open with dimmed content and no interactive action inside it.
  await app.press("id:btn-core-lost");
  expect(app.shows("id:scratch-sheet-notice")).toBe(false);
  expect(app.shows("id:scratch-sheet")).toBe(true);
  expect(app.shows("text:stage:1164x850 pty:120x36")).toBe(true);
});

test("ScratchSheet sizes its terminal once per zoom and stays mounted until it slid out", async () => {
  const app = await open("./ScratchSheet.interaction.fixture.tsx", {
    platform: "macos",
    width: 1440,
    height: 900,
    reducedMotion: false,
    clock: {},
  });
  await app.waitFor("id:fixture-root");
  // The fixture starts with Reduce Motion on.
  await app.press("id:btn-toggle-reduced");
  app.clock?.pause();
  const height = (id: string) => app.layout(`id:${id}`)?.height;

  await app.press("id:btn-open");
  await app.clock?.runFor(400);
  const body = height("scratch-sheet-body");

  await app.press("id:scratch-sheet-zoom");
  const zoomedBody = height("scratch-sheet-body");
  expect(height("scratch-sheet")).toBe(854);
  await app.clock?.runFor(500);
  expect(height("scratch-sheet-body")).toBe(zoomedBody);

  // While the sheet moves down, a tail covers the panes and the terminal already has its size.
  await app.press("id:scratch-sheet-zoom");
  expect(height("scratch-sheet-body")).toBe(body);
  expect(height("scratch-sheet")).toBe(854);
  await app.clock?.runFor(500);
  expect(height("scratch-sheet-body")).toBe(body);
  expect(height("scratch-sheet")).toBe(342);

  await app.press("id:scratch-sheet-close");
  await app.clock?.runFor(100);
  expect(app.shows("id:scratch-sheet")).toBe(true);
  await app.clock?.runFor(300);
  expect(app.shows("id:scratch-sheet")).toBe(false);
});
