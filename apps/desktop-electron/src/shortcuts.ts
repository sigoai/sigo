import type { DesktopCommandId } from "@sigo/keymap";
import {
  desktopPageZoomSchema,
  desktopShortcutResultSchema,
  desktopShortcutSnapshotSchema,
  type DesktopMenu,
  type DesktopPageZoom,
  type DesktopShortcutSnapshot,
} from "@sigo/keymap/desktop-contract";
import { Menu, type BrowserWindow, type MenuItemConstructorOptions } from "electron";

export const shortcutChannels = {
  command: "workbench-shortcut-command",
  snapshot: "workbench-shortcut-snapshot",
  result: "workbench-shortcut-result",
  zoom: "workbench-page-zoom",
};

function pageZoom(target: BrowserWindow | undefined, action: DesktopPageZoom): void {
  if (!target?.isFocused()) return;
  const contents = target.webContents;
  contents.zoomLevel = action === "reset" ? 0 : contents.zoomLevel + (action === "in" ? 0.5 : -0.5);
}

/**
 * Command items of one native menu, generated from the renderer's Command registry (titles, placement, and effective
 * bindings arrive in the snapshot). Before the workbench publishes a snapshot there are no Command items.
 */
function menuItems(
  menu: DesktopMenu,
  snapshot: DesktopShortcutSnapshot | undefined,
  dispatch: (id: DesktopCommandId) => void,
) {
  return (snapshot?.menu ?? [])
    .filter((item) => item.menu === menu)
    .map(({ action, title, labels }): MenuItemConstructorOptions => {
      const hint = labels.join(" / ");
      // Keybindings are display-only menu text; native Electron accelerators would bypass live page focus and IME composition checks.
      return {
        id: action,
        label: hint ? `${title}  ${hint}` : title,
        enabled: snapshot?.available.includes(action) ?? false,
        click: () => dispatch(action),
      };
    });
}

/** Application menu: registered shortcuts are grouped under Sigo / View / Terminal; Edit and Window use system roles. */
function installAppMenu(
  snapshot: DesktopShortcutSnapshot | undefined,
  dispatch: (id: DesktopCommandId) => void,
  zoom: (action: DesktopPageZoom) => void,
  updateItem: MenuItemConstructorOptions | undefined,
  installCommand: (() => void) | undefined,
): void {
  const navigation = menuItems("navigation", snapshot, dispatch);
  const template: MenuItemConstructorOptions[] = [
    {
      label: "Sigo",
      submenu: [
        { role: "about", label: "About Sigo" },
        ...(updateItem ? [updateItem] : []),
        ...(installCommand
          ? [{ id: "install-sigo-command", label: "Install sigo command", click: installCommand }]
          : []),
        { type: "separator" },
        ...menuItems("app", snapshot, dispatch),
        { type: "separator" },
        { role: "services", label: "Services" },
        { type: "separator" },
        { role: "hide", label: "Hide Sigo" },
        { role: "hideOthers", label: "Hide Others" },
        { role: "unhide", label: "Show All" },
        { type: "separator" },
        { role: "quit", label: "Quit Sigo" },
      ],
    },
    { role: "editMenu", label: "Edit" },
    {
      label: "View",
      submenu: [
        ...menuItems("view", snapshot, dispatch),
        { type: "separator" },
        // Menu clicks still zoom the entire page. Keyboard shortcuts are routed in the renderer
        // based on current DOM focus, so these three items intentionally omit accelerators.
        { id: "page-zoom-reset", label: "Actual Size", click: () => zoom("reset") },
        { id: "page-zoom-in", label: "Zoom In", click: () => zoom("in") },
        { id: "page-zoom-out", label: "Zoom Out", click: () => zoom("out") },
        { type: "separator" },
        { role: "togglefullscreen", label: "Toggle Full Screen" },
        { role: "toggleDevTools", label: "Toggle Developer Tools" },
      ],
    },
    {
      label: "Terminal",
      submenu: [
        ...menuItems("terminal", snapshot, dispatch),
        ...(navigation.length > 0 ? [{ label: "Navigation", submenu: navigation }] : []),
      ],
    },
    { role: "windowMenu", label: "Window" },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

export interface DesktopShortcutMenuOptions {
  /** Dynamic update action rendered immediately below "About Sigo" and preserved across rebuilds. */
  readonly updateItem?: MenuItemConstructorOptions;
  readonly installCommand?: () => void;
}

/** Native key events go straight to the page; this only dispatches explicit menu selections. */
export function createDesktopShortcutMenu(options?: DesktopShortcutMenuOptions) {
  let target: BrowserWindow | undefined;
  let active: DesktopShortcutSnapshot | undefined;
  let currentUpdateItem: MenuItemConstructorOptions | undefined = options?.updateItem;
  let request = 0;

  function render(snapshot?: DesktopShortcutSnapshot) {
    active = snapshot;
    installAppMenu(
      snapshot,
      (action) => {
        if (active !== snapshot || !snapshot?.available.includes(action) || !target?.isFocused())
          return;
        target.webContents.send(shortcutChannels.command, {
          document: snapshot.document,
          generation: snapshot.generation,
          request: ++request,
          action,
        });
      },
      (action) => pageZoom(target, action),
      currentUpdateItem,
      options?.installCommand,
    );
  }

  render();
  return {
    setUpdateItem(item: MenuItemConstructorOptions | undefined) {
      currentUpdateItem = item;
      render(active);
    },
    attach(view: BrowserWindow) {
      target = view;
      render();
      const clear = () => {
        if (target === view) render();
      };
      // Clear stale menus when the main frame commits a new document; in-app routing only bumps scope generation.
      view.webContents.on("did-navigate", clear);
      view.webContents.on("render-process-gone", clear);
      view.once("closed", () => {
        if (target !== view) return;
        target = undefined;
        render();
      });
    },
    sync(raw: unknown) {
      const parsed = desktopShortcutSnapshotSchema.safeParse(raw);
      if (!parsed.success) return;
      const next = parsed.data;
      if (active && (active.document !== next.document || active.generation >= next.generation))
        return;
      render(next);
    },
    zoom(raw: unknown) {
      const action = desktopPageZoomSchema.safeParse(raw);
      if (action.success) pageZoom(target, action.data);
    },
    result(raw: unknown) {
      const parsed = desktopShortcutResultSchema.safeParse(raw);
      if (!parsed.success) return;
      const result = parsed.data;
      if (
        result.outcome === "stale" &&
        result.request === request &&
        active?.document === result.document &&
        active.generation === result.generation
      )
        render();
    },
  };
}
