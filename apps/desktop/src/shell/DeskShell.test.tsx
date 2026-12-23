import { expect, open, test } from "nsh/test";

import {
  resolveNarrowWindowLayout,
  resolveWorkArea,
  RIGHT_RAIL_WIDTH,
  SIDEBAR_OPEN_WIDTH,
} from "./narrow-window.ts";

test("resolveNarrowWindowLayout enforces Decision 0159 breakpoints and auto-restore", () => {
  // >= 1080px with room for push (>= 480px stage): both sidebar and right rail dock inline.
  const wide = resolveNarrowWindowLayout({
    windowWidth: 1440,
    sidebarUserCollapsed: false,
    sidebarManualOverlayOpen: false,
    rightRailOpen: true,
  });
  expect(wide.sidebarMode).toBe("inline");
  expect(wide.rightRailMode).toBe("inline");
  expect(wide.sidebarInlineWidth).toBe(SIDEBAR_OPEN_WIDTH);
  expect(wide.rightRailInlineWidth).toBe(RIGHT_RAIL_WIDTH);
  expect(wide.stageWidth).toBe(1440 - SIDEBAR_OPEN_WIDTH - RIGHT_RAIL_WIDTH);

  // 820px..1079px: right rail ALWAYS degrades to overlay while sidebar stays inline.
  const medium = resolveNarrowWindowLayout({
    windowWidth: 1079,
    sidebarUserCollapsed: false,
    sidebarManualOverlayOpen: false,
    rightRailOpen: true,
  });
  expect(medium.sidebarMode).toBe("inline");
  expect(medium.sidebarAutoCollapsed).toBe(false);
  expect(medium.rightRailMode).toBe("overlay");
  expect(medium.rightRailInlineWidth).toBe(0);

  // < 820px: sidebar auto-collapses so main stage retains full window width.
  const narrow = resolveNarrowWindowLayout({
    windowWidth: 819,
    sidebarUserCollapsed: false,
    sidebarManualOverlayOpen: false,
    rightRailOpen: true,
  });
  expect(narrow.sidebarAutoCollapsed).toBe(true);
  expect(narrow.sidebarMode).toBe("collapsed");
  expect(narrow.sidebarInlineWidth).toBe(0);
  expect(narrow.rightRailMode).toBe("overlay");
  expect(narrow.stageWidth).toBe(819);

  // Manual toggle while narrow reveals sidebar as overlay without mutating userCollapsed.
  const narrowOverlay = resolveNarrowWindowLayout({
    windowWidth: 640,
    sidebarUserCollapsed: false,
    sidebarManualOverlayOpen: true,
    rightRailOpen: false,
  });
  expect(narrowOverlay.sidebarMode).toBe("overlay");
  expect(narrowOverlay.stageWidth).toBe(640);

  // Widening back to >= 820px auto-restores sidebar when user did not explicitly collapse it.
  const restored = resolveNarrowWindowLayout({
    windowWidth: 900,
    sidebarUserCollapsed: false,
    sidebarManualOverlayOpen: false,
    rightRailOpen: false,
  });
  expect(restored.sidebarAutoCollapsed).toBe(false);
  expect(restored.sidebarMode).toBe("inline");

  // Explicit user collapse stays collapsed even after widening back to >= 820px.
  const staysCollapsed = resolveNarrowWindowLayout({
    windowWidth: 1280,
    sidebarUserCollapsed: true,
    sidebarManualOverlayOpen: false,
    rightRailOpen: false,
  });
  expect(staysCollapsed.sidebarMode).toBe("collapsed");
});

test("cards keep 8px to the window edges, and none beside the open sidebar", () => {
  const size = { width: 1440, height: 900 };
  expect(resolveWorkArea({ ...size, sidebarInline: true })).toEqual({
    x: 264,
    y: 8,
    width: 1168,
    height: 884,
  });
  expect(
    resolveWorkArea({ ...size, sidebarInline: false, rightRailInlineWidth: RIGHT_RAIL_WIDTH }),
  ).toEqual({ x: 8, y: 8, width: 1152, height: 884 });
  expect(resolveWorkArea({ width: 200, height: 900, sidebarInline: true })).toBe(undefined);
});

test("DeskShell keeps the sidebar and panes mounted across stage switches and collapses", async () => {
  const app = await open("./DeskShell.fixture.tsx", { platform: "macos" });

  expect(app.shows("id:desktop-shell-root")).toBe(true);
  expect(app.shows("id:workbench-sidebar")).toBe(true);
  expect(app.shows("Workbench mounts: 1")).toBe(true);
  const stage = app.layout("id:desktop-workbench-stage-host");
  const shell = app.layout("id:desktop-shell-root");
  expect(stage?.x).toBe(SIDEBAR_OPEN_WIDTH);
  // There is no top bar: the cards start 8px below the window edge (decision 0168).
  expect((stage?.y ?? 0) - (shell?.y ?? 0)).toBe(8);

  const baselineMounts = app.workCounts().mountItems;
  const beforeCollapse = baselineMounts;
  await app.press("id:workbench-sidebar-toggle");
  await app.waitUntil(() => app.layout("id:desktop-workbench-stage-host")?.x === 8);
  // Hidden, yet mounted: opening it again does not build the list again.
  expect(app.shows("id:workbench-sidebar")).toBe(false);
  await app.press("id:workbench-sidebar-toggle");
  await app.waitFor("id:workbench-sidebar");
  expect(app.workCounts().mountItems - beforeCollapse).toBeLessThan(baselineMounts / 2);

  const beforeStageSwitch = app.workCounts().mountItems;
  await app.press("id:btn-stage-web");
  await app.waitFor("id:web-surface-host");
  expect(app.shows("Workbench mounts: 1")).toBe(false);
  await app.press("id:btn-stage-workbench");
  expect(app.shows("Workbench mounts: 1")).toBe(true);
  expect(app.workCounts().mountItems - beforeStageSwitch).toBeLessThan(baselineMounts / 2);

  await app.press("id:btn-stage-home");
  await app.waitFor("id:home-page");
  expect(app.shows("Workbench mounts: 1")).toBe(false);

  // With a core and no terminals there is Home, not an empty page (decision 0169).
  await app.press("id:btn-stage-empty");
  await app.waitFor("id:home-page");
  await app.press("id:btn-stage-connecting");
  await app.waitFor("Loading terminals");
  expect(app.shows("id:home-page")).toBe(false);

  await app.press("id:btn-stage-core-lost");
  await app.waitFor("Your terminals do not answer");
  expect(app.shows("id:workbench-sidebar")).toBe(true);
  await app.press("id:btn-stage-workbench");
  expect(app.shows("Workbench mounts: 1")).toBe(true);
});

test("Files is a card beside the panes, then over them, and the sidebar folds in a narrow window", async () => {
  const app = await open("./DeskShell.fixture.tsx", { platform: "macos" });

  await app.press("id:btn-toggle-files");
  await app.waitFor("id:desk-right-rail-inline");
  await app.press("id:btn-width-1079");
  await app.waitFor("id:desk-right-rail-overlay");
  expect(app.shows("id:workbench-sidebar")).toBe(true);
  await app.press("id:btn-width-819");
  await app.waitUntil(() => !app.shows("id:workbench-sidebar"));

  await app.press("id:btn-width-1440");
  await app.waitFor("id:desk-right-rail-inline");
  await app.waitFor("id:workbench-sidebar");

  // Files belongs to the panes: a Web page and Home hide it, and it comes back with them.
  await app.press("id:btn-stage-web");
  await app.waitFor("id:web-surface-host");
  expect(app.shows("id:desk-right-rail-inline")).toBe(false);
  await app.press("id:btn-stage-workbench");
  await app.waitFor("id:desk-right-rail-inline");
});

test("the sidebar command in a narrow window shows the sidebar without changing what is stored", async () => {
  const app = await open("./DeskShell.fixture.tsx", { platform: "macos" });

  await app.press("id:btn-width-819");
  await app.waitUntil(() => !app.shows("id:workbench-sidebar"));
  await app.press("id:btn-toggle-sidebar");
  await app.waitFor("id:workbench-sidebar");
  await app.press("id:btn-toggle-sidebar");
  await app.waitUntil(() => !app.shows("id:workbench-sidebar"));

  await app.press("id:btn-width-1440");
  await app.waitFor("id:workbench-sidebar");
  await app.press("id:btn-toggle-sidebar");
  await app.waitUntil(() => !app.shows("id:workbench-sidebar"));
});

test("a Web surface stays available during Workbench recovery", async () => {
  const app = await open("./DeskShell.fixture.tsx", { platform: "macos" });

  await app.press("id:btn-stage-web");
  await app.waitFor("id:web-surface-host");
  await app.press("id:btn-toggle-recovery");
  expect(app.shows("id:web-surface-host")).toBe(true);
  expect(app.shows("id:desktop-startup-recovery")).toBe(false);

  await app.press("id:btn-stage-workbench");
  await app.waitFor("id:desktop-startup-recovery");
  expect(app.shows("id:workbench-sidebar")).toBe(true);
  await app.press("id:btn-toggle-recovery");
  await app.waitFor("Workbench mounts: 1");
});
