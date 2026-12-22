import { expect, open, test } from "nsh/test";

import {
  DEFAULT_RIGHT_RAIL_WIDTH,
  resolveNarrowWindowLayout,
  SIDEBAR_OPEN_WIDTH,
} from "./narrow-window.ts";

test("resolveNarrowWindowLayout enforces Decision 0159 breakpoints and auto-restore", () => {
  // >= 1080px with room for push (>= 480px stage): both sidebar and right rail dock inline.
  const wide = resolveNarrowWindowLayout({
    windowWidth: 1440,
    sidebarUserCollapsed: false,
    sidebarManualOverlayOpen: false,
    rightRailOpen: true,
    rightRailWidth: DEFAULT_RIGHT_RAIL_WIDTH,
  });
  expect(wide.sidebarMode).toBe("inline");
  expect(wide.rightRailMode).toBe("inline");
  expect(wide.sidebarInlineWidth).toBe(SIDEBAR_OPEN_WIDTH);
  expect(wide.rightRailInlineWidth).toBe(DEFAULT_RIGHT_RAIL_WIDTH);
  expect(wide.stageWidth).toBe(1440 - SIDEBAR_OPEN_WIDTH - DEFAULT_RIGHT_RAIL_WIDTH);

  // >= 1080px but right rail width would leave < 480px stage: right rail degrades to overlay first.
  const tightWide = resolveNarrowWindowLayout({
    windowWidth: 1080,
    sidebarUserCollapsed: false,
    sidebarManualOverlayOpen: false,
    rightRailOpen: true,
    rightRailWidth: 400,
  });
  expect(tightWide.sidebarMode).toBe("inline");
  expect(tightWide.rightRailMode).toBe("overlay");
  expect(tightWide.stageWidth).toBe(1080 - SIDEBAR_OPEN_WIDTH);

  // 820px..1079px: right rail ALWAYS degrades to overlay while sidebar stays inline.
  const medium = resolveNarrowWindowLayout({
    windowWidth: 1079,
    sidebarUserCollapsed: false,
    sidebarManualOverlayOpen: false,
    rightRailOpen: true,
    rightRailWidth: 280,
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
    rightRailWidth: 340,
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

test("DeskShell keeps sidebar and titlebar persistent across Main Stage switches and collapses without whole-tree rebuild", async () => {
  const app = await open("./DeskShell.fixture.tsx", { platform: "macos" });

  expect(app.shows("id:desktop-shell-root")).toBe(true);
  expect(app.shows("id:desk-titlebar")).toBe(true);
  expect(app.shows("id:workbench-sidebar")).toBe(true);
  expect(app.shows("id:desk-titlebar-new-terminal")).toBe(false);
  expect(app.shows("id:workbench-create-menu-button")).toBe(true);
  expect(app.shows("Workbench mounts: 1")).toBe(true);
  expect(app.layout("id:workbench-tabbar-root")?.x).toBe(
    app.layout("id:desktop-workbench-stage-host")?.x,
  );

  const baselineMounts = app.workCounts().mountItems;

  // 1. Sidebar collapse reveals Space tile + name in TitleBar and never rebuilds the tree.
  const beforeCollapse = app.workCounts();
  await app.press("id:workbench-sidebar-toggle");
  await app.waitFor("id:desk-titlebar-collapsed-space");
  expect(app.shows("id:desk-titlebar-space-tile")).toBe(true);
  expect(app.shows("id:desk-titlebar-space-name")).toBe(true);
  // Sidebar is visually clipped (w=0) when collapsed, yet remains mounted without rebuilding.
  expect(app.shows("id:workbench-sidebar")).toBe(false);
  const afterCollapse = app.workCounts();
  expect(afterCollapse.mountItems - beforeCollapse.mountItems).toBeLessThan(baselineMounts / 2);

  // Expand sidebar again: zero whole-tree rebuild, sidebar immediately visible again.
  const beforeExpand = app.workCounts();
  await app.press("id:workbench-sidebar-toggle");
  expect(app.shows("id:desk-titlebar-collapsed-space")).toBe(false);
  expect(app.shows("id:workbench-sidebar")).toBe(true);
  expect(app.layout("id:workbench-tabbar-root")?.x).toBe(
    app.layout("id:desktop-workbench-stage-host")?.x,
  );
  const afterExpand = app.workCounts();
  expect(afterExpand.mountItems - beforeExpand.mountItems).toBeLessThan(baselineMounts / 2);

  // 2. Full-screen transition keeps titlebar controls interactive and aligned.
  await app.press("id:btn-toggle-fullscreen");
  await app.press("id:workbench-sidebar-toggle");
  await app.waitFor("id:desk-titlebar-collapsed-space");
  await app.press("id:workbench-sidebar-toggle");
  await app.press("id:btn-toggle-fullscreen");

  // 3. Main Stage switch: Workbench -> Web surface -> Workbench has ZERO pane stage remounts.
  const beforeStageSwitch = app.workCounts();
  await app.press("id:btn-stage-web");
  expect(app.shows("id:desk-titlebar")).toBe(true);
  expect(app.shows("id:workbench-sidebar")).toBe(true);
  await app.press("id:btn-stage-workbench");
  expect(app.shows("Workbench mounts: 1")).toBe(true);
  const afterStageSwitch = app.workCounts();
  expect(afterStageSwitch.mountItems - beforeStageSwitch.mountItems).toBeLessThan(
    baselineMounts / 2,
  );

  // 4. Startup, empty, and CoreLost states keep TitleBar and Sidebar mounted.
  await app.press("id:btn-stage-empty");
  await app.waitFor("No terminals yet");
  expect(app.shows("id:desk-titlebar")).toBe(true);
  expect(app.shows("id:workbench-sidebar")).toBe(true);

  await app.press("id:btn-stage-connecting");
  await app.waitFor("Loading terminals");
  expect(app.shows("No terminals yet")).toBe(false);
  expect(app.shows("id:empty-work-new-terminal")).toBe(false);

  await app.press("id:btn-stage-core-lost");
  await app.waitFor("Can't reach local core");
  expect(app.shows("id:desk-titlebar")).toBe(true);
  expect(app.shows("id:workbench-sidebar")).toBe(true);
  await app.press("id:btn-stage-workbench");

  // 5. Narrow-window rules: Files rail degrades to overlay at 1079px; sidebar auto-collapses at 819px.
  await app.press("id:desk-titlebar-files-toggle");
  await app.waitFor("id:desk-right-rail-inline");

  await app.press("id:btn-width-1079");
  await app.waitFor("id:desk-right-rail-overlay");
  expect(app.shows("id:desk-titlebar-collapsed-space")).toBe(false);

  await app.press("id:btn-width-819");
  await app.waitFor("id:desk-titlebar-collapsed-space");

  // Widening back to 1440px auto-restores sidebar and re-docks Files rail inline.
  await app.press("id:btn-width-1440");
  await app.waitFor("id:desk-right-rail-inline");
  expect(app.shows("id:desk-titlebar-collapsed-space")).toBe(false);
});

test("Web surface owns the top row and stays available during Workbench recovery", async () => {
  const app = await open("./DeskShell.fixture.tsx", { platform: "macos" });

  await app.press("id:desk-titlebar-files-toggle");
  await app.waitFor("id:desk-right-rail-inline");
  await app.press("id:btn-stage-web");
  await app.waitFor("id:web-surface-host");
  expect(app.shows("id:desk-titlebar")).toBe(true);
  expect(app.shows("id:workbench-sidebar")).toBe(true);
  expect(app.shows("id:workbench-sidebar-toggle")).toBe(true);
  expect(app.shows("id:workbench-create-menu-button")).toBe(false);
  expect(app.shows("id:desk-titlebar-files-toggle")).toBe(false);
  expect(app.shows("id:desk-right-rail-inline")).toBe(false);
  expect(app.layout("id:desk-web-surface-stage-host")?.y).toBe(app.layout("id:desk-titlebar")?.y);
  await app.press("id:workbench-sidebar-toggle");
  expect(app.shows("id:desk-titlebar-collapsed-space")).toBe(false);
  expect(app.shows("id:web-surface-host")).toBe(true);
  await app.press("id:workbench-sidebar-toggle");
  await app.press("id:btn-toggle-recovery");
  expect(app.shows("id:web-surface-host")).toBe(true);
  expect(app.shows("id:desktop-startup-recovery")).toBe(false);

  await app.press("id:btn-stage-workbench");
  await app.waitFor("id:desktop-startup-recovery");
  expect(app.shows("id:workbench-sidebar")).toBe(true);
  await app.press("id:btn-toggle-recovery");
  await app.waitFor("id:workbench-create-menu-button");
  expect(app.shows("id:desk-right-rail-inline")).toBe(true);
  expect(app.shows("Workbench mounts: 1")).toBe(true);
});
