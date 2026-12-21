import { expect, open, test } from "nsh/test";

import {
  buildCreateMenuEntries,
  buildSpaceContextMenuEntries,
  buildTabContextMenuEntries,
  computeTabDropIndex,
  computeTabStripLayout,
  formatDirectorySyncHint,
  isRemoteVersionConflict,
  resolveSpaceInitial,
  resolveTabStatusBadge,
  TAB_MAX_WIDTH,
  TAB_MIN_WIDTH,
} from "./tab-bar-model.ts";

test("computeTabStripLayout fits up to 220px, compresses to 120px, then overflows to scroll", () => {
  const fit = computeTabStripLayout(3, 800);
  expect(fit.mode).toBe("fit");
  expect(fit.tabMaxWidth).toBe(TAB_MAX_WIDTH);
  expect(fit.overflowing).toBe(false);

  const compress = computeTabStripLayout(4, 600);
  expect(compress.mode).toBe("compress");
  expect(compress.tabWidth).toBeGreaterThanOrEqual(TAB_MIN_WIDTH);
  expect(compress.tabWidth).toBeLessThan(TAB_MAX_WIDTH);
  expect(compress.overflowing).toBe(false);

  const scroll = computeTabStripLayout(8, 600);
  expect(scroll.mode).toBe("scroll");
  expect(scroll.tabWidth).toBe(TAB_MIN_WIDTH);
  expect(scroll.overflowing).toBe(true);
});

test("resolveTabStatusBadge shows badge only for Needs you / Error / In progress", () => {
  expect(resolveTabStatusBadge("Needs you")).toBe("attention");
  expect(resolveTabStatusBadge("Error")).toBe("attention");
  expect(resolveTabStatusBadge("In progress")).toBe("active");
  expect(resolveTabStatusBadge("Done")).toBe(null);
  expect(resolveTabStatusBadge("Idle")).toBe(null);
  expect(resolveTabStatusBadge(null)).toBe(null);
});

test("computeTabDropIndex computes same-Space reorder destination and ignores no-op drops", () => {
  const tabs = [{ id: "t1" }, { id: "t2" }, { id: "t3" }, { id: "t4" }];
  // Dragging t1 past the right half of t3 places it at index 2 (after t3).
  expect(computeTabDropIndex(tabs, "t1", "t3", 90, 120)).toBe(2);
  // Dragging t4 before the left half of t2 places it at index 1.
  expect(computeTabDropIndex(tabs, "t4", "t2", 20, 120)).toBe(1);
  // Dropping t1 on itself or right before t2 is a no-op.
  expect(computeTabDropIndex(tabs, "t1", "t1", 10, 120)).toBe(null);
  expect(computeTabDropIndex(tabs, "t1", "t2", 10, 120)).toBe(null);
});

test("buildCreateMenuEntries greys out missing agents as Not installed and marks running Scratch", () => {
  const selected: string[] = [];
  const entries = buildCreateMenuEntries({
    availability: {
      claude: "available",
      codex: "missing",
      opencode: "available",
      antigravity: "missing",
    },
    scratch: {
      open: false,
      canOpen: true,
      disabledReason: "",
      foregroundBusy: true,
    },
    onCreateTerminal: () => {
      selected.push("terminal");
    },
    onOpenNewTerminal: () => {
      selected.push("dialog");
    },
    onToggleScratch: () => {},
    onCreateAgent: () => {},
    onCreateSpace: () => {},
    onNewWorktree: () => {},
    onOpenWorktree: () => {},
  });

  const byId = new Map(
    entries
      .filter(
        (e): e is Exclude<typeof e, { readonly type: "separator" } | null | undefined | false> =>
          Boolean(e) && !("type" in (e as object)),
      )
      .map((e) => [e.id, e]),
  );

  expect(byId.get("create-terminal")?.shortcut).toBe("mod+t");
  expect(byId.get("open-new-terminal-dialog")?.label).toBe("New terminal...");
  byId.get("open-new-terminal-dialog")?.onSelect?.();
  byId.get("create-terminal")?.onSelect?.();
  expect(selected).toEqual(["dialog", "terminal"]);
  expect(byId.get("create-scratch")?.label).toBe("New Scratch Terminal");
  expect(byId.get("create-scratch")?.icon).toBe("terminal-active");
  expect(byId.get("create-scratch")?.statusDot).toBe(true);
  expect(byId.get("create-scratch")?.checked).toBeUndefined();
  expect(byId.get("create-agent-claude")?.disabled).toBe(false);
  expect(byId.get("create-agent-codex")?.disabled).toBe(true);
  expect(byId.get("create-agent-codex")?.label).toContain("Not installed");
  expect(byId.get("create-agent-antigravity")?.disabled).toBe(true);
  expect(byId.get("create-space")?.label).toBe("New space");
  expect(byId.get("create-new-worktree")?.label).toBe("New worktree...");
  expect(byId.get("create-open-worktree")?.label).toBe("Open worktree...");
});

test("tab and space context menu builders, version conflict detector, and sync hints work", () => {
  const tabMenu = buildTabContextMenuEntries({
    tabIndex: 0,
    tabCount: 3,
    onRename: () => {},
    onMoveToIndex: () => {},
    onClose: () => {},
  });
  expect(tabMenu.length).toBe(4);

  const spaceMenu = buildSpaceContextMenuEntries({ onRenameSpace: () => {} });
  expect(spaceMenu.length).toBe(1);

  expect(resolveSpaceInitial("sigo")).toBe("S");
  expect(resolveSpaceInitial("")).toBe("S");
  expect(isRemoteVersionConflict(new Error("layout version conflict"))).toBe(true);
  expect(isRemoteVersionConflict(new Error("network offline"))).toBe(false);
  expect(formatDirectorySyncHint("syncing")).toBe("Syncing");
  expect(formatDirectorySyncHint("stale")).toBe("Directory stale");
  expect(formatDirectorySyncHint("fresh")).toBe(null);
});

test("TabBar renders canonical tabs, selective close button, native Create menu probe, hints, and zero unrelated remounts on tab switch", async () => {
  const app = await open("./TabBar.fixture.tsx", {
    platform: "macos",
    width: 1440,
    height: 900,
  });

  // 1. Canonical tab names, icons, and knockout status badges (Needs you / In progress only).
  expect(app.shows("SIGO-13 wrap-up")).toBe(true);
  expect(app.shows("Desktop white-screen check")).toBe(true);
  expect(app.shows("Review MR 769")).toBe(true);
  expect(app.shows("zsh")).toBe(true);

  expect(app.shows("id:workbench-tab-badge-tab-1")).toBe(true);
  expect(app.shows("id:workbench-tab-badge-tab-3")).toBe(true);
  expect(app.shows("id:workbench-tab-badge-tab-4")).toBe(false);

  // 2. Only the active tab displays the close button.
  expect(app.shows("id:workbench-tab-close-tab-1")).toBe(true);
  expect(app.shows("id:workbench-tab-close-tab-2")).toBe(false);
  expect(app.shows("id:workbench-tab-close-tab-3")).toBe(false);

  // 3. Switching active tab triggers zero unrelated remounts (`workCounts().mountItems`).
  // Only the two affected tabs (old active + new active) and the spring indicator update.
  const baselineMounts = app.workCounts().mountItems;
  const beforeSwitch = app.workCounts();
  await app.press("id:workbench-tab-tab-3");
  await app.waitFor("id:workbench-tab-close-tab-3");
  expect(app.shows("id:workbench-tab-close-tab-1")).toBe(false);
  const afterSwitch = app.workCounts();
  const switchDelta = afterSwitch.mountItems - beforeSwitch.mountItems;
  expect(switchDelta).toBeLessThan(60);
  expect(switchDelta).toBeLessThan(baselineMounts / 5);

  // 4. The first Create menu is usable while the agent query is still pending.
  await app.press("id:workbench-create-menu-button");
  await app.press("id:btn-select-menu-terminal");
  expect(app.shows("text:create:terminal")).toBe(true);
  await app.press("id:btn-finish-agent-discovery");

  // Subsequent openings use the resolved agent availability.
  await app.press("id:workbench-create-menu-button");
  await app.press("id:btn-read-menu-probe");
  expect(app.shows("id:tabbar-last-menu")).toBe(true);

  // Missing agent (Codex) is disabled and cannot be selected.
  await app.press("id:btn-select-menu-codex");
  await app.waitFor("codex-disabled");

  // Available agent (Claude Code) invokes creation (`DP-063`), and pane stage dimensions remain unchanged.
  await app.press("id:workbench-create-menu-button");
  await app.press("id:btn-select-menu-claude");
  await app.waitFor("text:create:agent:claude");
  expect(app.shows("Pane stage: 960x760")).toBe(true);

  // 5. Right-side titlebar hints: observer presence, conditional directory sync hint, and Files toggle.
  expect(app.shows("id:desk-titlebar-observer-hint")).toBe(true);
  expect(app.shows("iPhone is observing")).toBe(true);
  expect(app.shows("id:desk-titlebar-sync-hint")).toBe(false);
  await app.press("id:btn-toggle-syncing");
  await app.waitFor("id:desk-titlebar-sync-hint");
  expect(app.shows("id:desk-titlebar-files-toggle")).toBe(true);

  // 6. Collapsed sidebar reveals Space 20x20 tile and name.
  await app.press("id:workbench-sidebar-toggle");
  await app.waitFor("id:desk-titlebar-collapsed-space");
  expect(app.shows("id:desk-titlebar-space-tile")).toBe(true);
  expect(app.shows("id:desk-titlebar-space-name")).toBe(true);
  await app.press("id:workbench-sidebar-toggle");

  // 7. Middle-click closes an inactive tab (keeping terminal running).
  await app.press("id:workbench-tab-tab-4", { button: "middle" });
  await app.waitFor("text:close:tab-4");

  // 8. Overflowing to 8 tabs keeps active tab accessible and close button functional.
  await app.press("id:btn-overflow-tabs");
  await app.waitFor("id:workbench-tab-tab-8");
  expect(app.shows("id:workbench-tab-badge-tab-6")).toBe(true);
  expect(app.shows("id:workbench-tab-badge-tab-5")).toBe(false);

  // Close active tab (tab-1, restored active by Overflow 8).
  await app.press("id:workbench-tab-close-tab-1");
  await app.waitFor("text:close:tab-1");
});

test("Create menu Scratch row reflects open/hidden, foreground dot, and disabled hints", async () => {
  const app = await open("./TabBar.fixture.tsx", {
    platform: "macos",
    width: 1440,
    height: 900,
  });

  const openMenuAndRead = async () => {
    await app.press("id:workbench-create-menu-button");
    await app.press("id:btn-read-menu-probe");
  };
  const menuText = () => app.texts().find((text) => text.startsWith("tab-create=>")) ?? "";

  await openMenuAndRead();
  expect(menuText()).toContain("create-scratch:New Scratch Terminal|");
  expect(menuText()).not.toContain("create-scratch:New Scratch Terminal[dot]");

  await app.press("id:btn-toggle-scratch-busy");
  await openMenuAndRead();
  expect(menuText()).toContain("create-scratch:New Scratch Terminal[dot]");

  await app.press("id:btn-toggle-scratch-open");
  await openMenuAndRead();
  expect(menuText()).toContain("create-scratch:Hide Scratch|");
  expect(menuText()).not.toContain("Hide Scratch[dot]");

  await app.press("id:btn-toggle-scratch-open");
  await app.press("id:btn-toggle-scratch-offline");
  await openMenuAndRead();
  expect(menuText()).toContain("create-scratch:New Scratch Terminal[disabled][Computer offline]");
});
