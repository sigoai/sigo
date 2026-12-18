import type { MenuItemConstructorOptions } from "electron";
import { beforeEach, expect, test, vi } from "vitest";

const templates: MenuItemConstructorOptions[][] = [];

vi.mock("electron", () => ({
  Menu: {
    buildFromTemplate: (template: MenuItemConstructorOptions[]) => template,
    setApplicationMenu: (template: MenuItemConstructorOptions[]) => templates.push(template),
  },
}));

const { createDesktopShortcutMenu, shortcutChannels } = await import("../src/shortcuts.ts");

const DOCUMENT = "4b0d3c56-8d7a-4c63-9e1e-3f1d2b1a0c99";

function submenu(label: string): MenuItemConstructorOptions[] {
  const menu = templates.at(-1)?.find((item) => item.label === label)?.submenu;
  return Array.isArray(menu) ? menu : [];
}

function item(id: string): MenuItemConstructorOptions | undefined {
  const all = templates.at(-1)?.flatMap((top) => (Array.isArray(top.submenu) ? top.submenu : []));
  const nested = all?.flatMap((entry) => (Array.isArray(entry.submenu) ? entry.submenu : []));
  return [...(all ?? []), ...(nested ?? [])].find((entry) => entry.id === id);
}

function window() {
  const send = vi.fn();
  return {
    send,
    view: {
      isFocused: () => true,
      once: vi.fn(),
      webContents: { send, on: vi.fn() },
    },
  };
}

beforeEach(() => {
  templates.length = 0;
});

test("native menus list only the Commands the renderer's registry published, with their effective bindings", () => {
  const menu = createDesktopShortcutMenu();
  expect(submenu("View").some((entry) => entry.id === "toggle-sidebar")).toBe(false);
  expect(submenu("Terminal").some((entry) => entry.label === "Navigation")).toBe(false);

  menu.sync({
    document: DOCUMENT,
    generation: 1,
    scope: "workbench",
    available: ["toggle-sidebar", "next-tab"],
    menu: [
      { action: "settings", menu: "app", title: "Settings", labels: ["⌘,"] },
      { action: "toggle-sidebar", menu: "view", title: "Expand sidebar", labels: ["⇧⌘J"] },
      { action: "search-spaces", menu: "view", title: "Search Spaces", labels: [] },
      { action: "next-tab", menu: "navigation", title: "Next tab", labels: ["⇧⌘]", "⌃Tab"] },
    ],
  });

  expect(item("settings")).toMatchObject({ label: "Settings  ⌘,", enabled: false });
  expect(item("toggle-sidebar")).toMatchObject({ label: "Expand sidebar  ⇧⌘J", enabled: true });
  // A Command without an effective binding shows its title only; menus never set native accelerators.
  expect(item("search-spaces")).toMatchObject({ label: "Search Spaces", enabled: false });
  expect(item("search-spaces")?.accelerator).toBeUndefined();
  expect(item("next-tab")).toMatchObject({ label: "Next tab  ⇧⌘] / ⌃Tab", enabled: true });
  expect(submenu("View").map(({ id }) => id)).toEqual(
    expect.arrayContaining(["toggle-sidebar", "search-spaces"]),
  );
});

test("a menu click sends the Command id of the current snapshot to the focused workbench", () => {
  const menu = createDesktopShortcutMenu();
  const target = window();
  menu.attach(target.view as never);
  menu.sync({
    document: DOCUMENT,
    generation: 2,
    scope: "workbench",
    available: ["toggle-sidebar"],
    menu: [{ action: "toggle-sidebar", menu: "view", title: "Collapse sidebar", labels: [] }],
  });
  const stale = item("toggle-sidebar");
  menu.sync({
    document: DOCUMENT,
    generation: 3,
    scope: "workbench",
    available: ["toggle-sidebar"],
    menu: [{ action: "toggle-sidebar", menu: "view", title: "Expand sidebar", labels: [] }],
  });
  stale?.click?.(undefined as never, undefined, undefined as never);
  expect(target.send).not.toHaveBeenCalled();

  item("toggle-sidebar")?.click?.(undefined as never, undefined, undefined as never);
  expect(target.send).toHaveBeenCalledWith(shortcutChannels.command, {
    document: DOCUMENT,
    generation: 3,
    request: 1,
    action: "toggle-sidebar",
  });
});

test("snapshots with unknown Command ids or menus are ignored", () => {
  const menu = createDesktopShortcutMenu();
  menu.sync({
    document: DOCUMENT,
    generation: 1,
    scope: "workbench",
    available: [],
    menu: [{ action: "format-disk", menu: "view", title: "Format disk", labels: [] }],
  });
  menu.sync({
    document: DOCUMENT,
    generation: 1,
    scope: "workbench",
    available: [],
    menu: [{ action: "toggle-sidebar", menu: "window", title: "Collapse sidebar", labels: [] }],
  });
  expect(item("format-disk")).toBeUndefined();
  expect(item("toggle-sidebar")).toBeUndefined();
});

test("View menu renders toggle-right-panel with dynamic contextual titles, bindings, and disabled state on none views", () => {
  const menu = createDesktopShortcutMenu();
  const target = window();
  menu.attach(target.view as never);

  menu.sync({
    document: DOCUMENT,
    generation: 1,
    scope: "workbench",
    available: ["toggle-right-panel", "toggle-files"],
    menu: [
      { action: "toggle-right-panel", menu: "view", title: "Show files", labels: ["⌥⌘B"] },
      { action: "toggle-files", menu: "view", title: "Files", labels: ["⇧⌘E"] },
    ],
  });
  expect(item("toggle-right-panel")).toMatchObject({
    label: "Show files  ⌥⌘B",
    enabled: true,
  });
  expect(submenu("View").map(({ id }) => id)).toEqual(
    expect.arrayContaining(["toggle-right-panel", "toggle-files"]),
  );

  menu.sync({
    document: DOCUMENT,
    generation: 2,
    scope: "workbench",
    available: ["toggle-right-panel"],
    menu: [
      { action: "toggle-right-panel", menu: "view", title: "Hide Bot home", labels: ["⌥⌘B"] },
      { action: "toggle-files", menu: "view", title: "Files", labels: ["⇧⌘E"] },
    ],
  });
  expect(item("toggle-right-panel")).toMatchObject({
    label: "Hide Bot home  ⌥⌘B",
    enabled: true,
  });
  expect(item("toggle-files")).toMatchObject({
    label: "Files  ⇧⌘E",
    enabled: false,
  });
  item("toggle-right-panel")?.click?.(undefined as never, undefined, undefined as never);
  expect(target.send).toHaveBeenCalledWith(shortcutChannels.command, {
    document: DOCUMENT,
    generation: 2,
    request: 1,
    action: "toggle-right-panel",
  });

  menu.sync({
    document: DOCUMENT,
    generation: 3,
    scope: "workbench",
    available: [],
    menu: [
      {
        action: "toggle-right-panel",
        menu: "view",
        title: "Toggle right panel",
        labels: ["Ctrl+Alt+B"],
      },
    ],
  });
  expect(item("toggle-right-panel")).toMatchObject({
    label: "Toggle right panel  Ctrl+Alt+B",
    enabled: false,
  });
  item("toggle-right-panel")?.click?.(undefined as never, undefined, undefined as never);
  expect(target.send).toHaveBeenCalledTimes(1);
});
