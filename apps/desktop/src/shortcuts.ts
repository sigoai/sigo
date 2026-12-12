import {
  DESKTOP_MENU_ACTIONS,
  SHORTCUT_ACTIONS,
  desktopShortcutBindings,
  sidebarActionLabel,
  type DesktopMenuAction,
  type DesktopPlatform,
} from "@sigo/keymap";
import {
  desktopPageZoomSchema,
  desktopShortcutResultSchema,
  desktopShortcutSnapshotSchema,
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

const platform: DesktopPlatform =
  process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : "linux";

function pageZoom(target: BrowserWindow | undefined, action: DesktopPageZoom): void {
  if (!target?.isFocused()) return;
  const contents = target.webContents;
  contents.zoomLevel = action === "reset" ? 0 : contents.zoomLevel + (action === "in" ? 0.5 : -0.5);
}

function menuItems(
  menu: (typeof DESKTOP_MENU_ACTIONS)[number]["menu"],
  snapshot: DesktopShortcutSnapshot | undefined,
  dispatch: (id: DesktopMenuAction) => void,
) {
  return DESKTOP_MENU_ACTIONS.filter((action) => action.menu === menu).map(
    ({ id }): MenuItemConstructorOptions => {
      const name =
        id === "toggle-sidebar"
          ? sidebarActionLabel(!!snapshot?.sidebarCollapsed)
          : SHORTCUT_ACTIONS[id][0];
      const hint = snapshot
        ? (
            snapshot.bindings?.find(({ action }) => action === id)?.labels ??
            desktopShortcutBindings(id, platform, snapshot.confirmed.includes(id))
          ).join(" / ")
        : "";
      // Keybindings are display-only menu text; native Electron accelerators would bypass live page focus and IME composition checks.
      return {
        id,
        label: hint ? `${name}  ${hint}` : name,
        enabled: snapshot?.available.includes(id) ?? false,
        click: () => dispatch(id),
      };
    },
  );
}

/** Application menu: registered shortcuts are grouped under Sigo / View / Terminal; Edit and Window use system roles. */
function installAppMenu(
  snapshot: DesktopShortcutSnapshot | undefined,
  dispatch: (id: DesktopMenuAction) => void,
  zoom: (action: DesktopPageZoom) => void,
  updateItem: MenuItemConstructorOptions | undefined,
  installCommand: (() => void) | undefined,
): void {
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
        { label: "Navigation", submenu: menuItems("navigation", snapshot, dispatch) },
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
