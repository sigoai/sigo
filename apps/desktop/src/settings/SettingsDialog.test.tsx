import { expect, open, test } from "nsh/test";

import {
  buildNativeTrayMenuItems,
  buildTrayCommitSignature,
  parseQuitEvaluation,
  parseTrayProjection,
  runNativeQuitFlow,
} from "../platform/index.ts";
import {
  buildDesktopSettingsPaletteItems,
  DESKTOP_SETTINGS_NAV_ITEMS,
  normalizeDesktopSettingsSection,
  OPEN_SETTINGS_PAGE_COMMAND,
  topSettingsSection,
} from "./settings-sections.ts";

test("Settings has four pages and Account, and old section names still open the right one", () => {
  expect(DESKTOP_SETTINGS_NAV_ITEMS.map((item) => item.id)).toEqual([
    "general",
    "appearance",
    "keyboard",
    "models",
  ]);
  for (const [section, page] of [
    ["computer", "general"],
    ["updates", "general"],
    ["notifications", "general"],
    ["terminal", "appearance"],
    ["shortcuts", "keyboard"],
    ["tokens", "tokens"],
    ["unknown", "general"],
  ] as const) {
    expect(normalizeDesktopSettingsSection(section, true)).toBe(page);
  }
  expect(normalizeDesktopSettingsSection("tokens", false)).toBe("account");
  expect(normalizeDesktopSettingsSection("devices", false)).toBe("account");
  // Add phone has its own way to sign in.
  expect(normalizeDesktopSettingsSection("add-phone", false)).toBe("add-phone");
  expect(topSettingsSection("add-phone")).toBe("account");
  expect(topSettingsSection("models")).toBe("models");

  const pages = buildDesktopSettingsPaletteItems(true);
  expect(pages.length).toBe(9);
  expect(buildDesktopSettingsPaletteItems(false).length).toBe(7);
  expect(pages.every((item) => item.primaryCommand === OPEN_SETTINGS_PAGE_COMMAND)).toBe(true);
});

test("NativeTrayBridge maps tray projection items and runs native AlertDialog quit flow", async () => {
  const raw = JSON.stringify({
    status: "Online",
    items: [
      { id: "status", label: "Online", enabled: false, action: "none" },
      { id: "open-sigo", label: "Open Sigo", enabled: true, action: "open-window" },
      {
        id: "desktop-update-action",
        label: "Download Update",
        enabled: true,
        action: "update-download",
      },
      { id: "go-offline", label: "Go offline", enabled: true, action: "go-offline" },
      { id: "separator", label: "---", enabled: false, action: "none" },
      { id: "quit-sigo", label: "Quit Sigo", enabled: true, action: "quit" },
    ],
  });
  const parsed = parseTrayProjection(raw);
  expect(parsed?.status).toBe("Online");

  const events: string[] = [];
  const menu = buildNativeTrayMenuItems(parsed!, {
    onOpenWindow: () => events.push("open-window"),
    onOpenSettings: () => events.push("open-settings"),
    onOpenUpdates: () => events.push("open-updates"),
    onClickItem: (id) => events.push(`click:${id}`),
    onUpdateAction: (action) => events.push(`update:${action}`),
    onQuit: () => events.push("quit"),
  });

  // Status item is disabled, and update actions accompany the existing tray commands.
  expect(menu.length).toBe(7);
  const first = menu[0];
  expect(first && "disabled" in first ? first.disabled : false).toBe(true);
  const openItem = menu[1];
  if (openItem && "onSelect" in openItem && openItem.onSelect) openItem.onSelect();
  const settingsItem = menu[2];
  if (settingsItem && "onSelect" in settingsItem && settingsItem.onSelect) settingsItem.onSelect();
  const updateItem = menu[3];
  if (updateItem && "onSelect" in updateItem && updateItem.onSelect) updateItem.onSelect();
  expect(events).toEqual([
    "open-window",
    "click:open-sigo",
    "open-window",
    "open-settings",
    "open-updates",
    "update:update-download",
  ]);

  // Equal-state menu projections keep an identical commit signature; real changes differ.
  const baselineSignature = buildTrayCommitSignature("Sigo - Online", menu);
  expect(
    buildTrayCommitSignature(
      "Sigo - Online",
      buildNativeTrayMenuItems(parsed!, {
        onOpenWindow: () => {},
        onOpenSettings: () => {},
        onOpenUpdates: () => {},
        onClickItem: () => {},
        onUpdateAction: () => {},
        onQuit: () => {},
      }),
    ),
  ).toBe(baselineSignature);
  expect(buildTrayCommitSignature("Sigo - Offline", menu)).not.toBe(baselineSignature);

  // Managed daemon quit confirmation: cancel does not quit, confirm quits and resolves dialog.
  const quitEval = parseQuitEvaluation(
    JSON.stringify({
      proceed: false,
      stopManagedDaemon: false,
      needsConfirmation: true,
      dialogId: 7,
      message: "Your phone will not be able to connect.",
    }),
  );
  expect(quitEval.needsConfirmation).toBe(true);

  let resolvedArgs: [number, boolean] | null = null;
  let quitCalled = false;
  const cancelled = await runNativeQuitFlow({
    requestQuit: async () =>
      JSON.stringify({
        proceed: false,
        stopManagedDaemon: false,
        needsConfirmation: true,
        dialogId: 7,
        message: "Stop daemon?",
      }),
    resolveQuitDialog: async (id, ok) => {
      resolvedArgs = [id, ok];
      return JSON.stringify({ proceed: ok });
    },
    confirm: async () => false,
    quitApp: () => {
      quitCalled = true;
    },
  });
  expect(cancelled).toBe(false);
  expect(resolvedArgs).toEqual([7, false]);
  expect(quitCalled).toBe(false);

  const confirmed = await runNativeQuitFlow({
    requestQuit: async () =>
      JSON.stringify({
        proceed: false,
        stopManagedDaemon: false,
        needsConfirmation: true,
        dialogId: 8,
        message: "Stop daemon?",
      }),
    resolveQuitDialog: async (id, ok) => {
      resolvedArgs = [id, ok];
      return JSON.stringify({ proceed: ok });
    },
    confirm: async () => true,
    quitApp: () => {
      quitCalled = true;
    },
  });
  expect(confirmed).toBe(true);
  expect(resolvedArgs).toEqual([8, true]);
  expect(quitCalled).toBe(true);
});

test("Settings opens every page, goes back from one inside another, and never creates WebViews", async () => {
  const app = await open("./SettingsDialog.fixture.tsx", { platform: "macos" });
  await app.waitFor("id:desk-settings-page-general");
  expect(app.shows("text:webviews:1")).toBe(true);
  expect(app.shows("id:desk-settings-back")).toBe(false);

  await app.press("id:desk-settings-nav-appearance");
  await app.waitFor("id:desk-settings-page-appearance");
  await app.press("id:desk-settings-theme-light");
  expect(app.shows("text:theme:light")).toBe(true);

  await app.press("id:desk-settings-nav-keyboard");
  await app.waitFor("id:desk-settings-page-keyboard");
  await app.press("id:desk-settings-nav-models");
  await app.waitFor("id:desk-settings-page-models");

  await app.press("id:desk-settings-nav-account");
  await app.waitFor("id:desk-settings-page-account");
  await app.press("id:desk-settings-account-devices");
  await app.waitFor("id:desk-settings-page-devices");
  await app.press("id:desk-settings-devices-add-phone");
  await app.waitFor("id:desk-settings-page-add-phone");
  expect(app.accessibility("id:desk-settings-nav-account")?.selected).toBe(true);
  await app.press("id:desk-settings-back");
  await app.waitFor("id:desk-settings-page-devices");
  await app.press("id:desk-settings-back");
  await app.waitFor("id:desk-settings-page-account");

  await app.press("id:desk-settings-account-plan");
  await app.waitFor("id:desk-settings-page-plan");
  await app.press("id:desk-settings-back");
  await app.waitFor("id:desk-settings-page-account");
  expect(app.shows("id:desk-settings-account-tokens")).toBe(true);

  // Signed out, Account only offers a way in.
  await app.window("fixture").pressClose();
  await app.press("id:fixture-toggle-signed-in");
  await app.press("id:fixture-open-settings");
  await app.waitFor("id:desk-settings-content");
  await app.press("id:desk-settings-nav-account");
  await app.waitFor("id:desktop-account-sign-in");
  expect(app.shows("id:desk-settings-account-plan")).toBe(false);

  expect(app.shows("text:webviews:1")).toBe(true);
  await app.window("fixture").pressClose();
});
