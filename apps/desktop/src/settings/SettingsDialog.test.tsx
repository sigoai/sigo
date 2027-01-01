import { expect, open, test } from "nsh/test";

import {
  buildNativeTrayMenuItems,
  buildTrayCommitSignature,
  parseTrayProjection,
} from "../platform/index.ts";
import {
  buildDesktopSettingsPaletteItems,
  DESKTOP_SETTINGS_NAV_ITEMS,
  normalizeDesktopSettingsSection,
  OPEN_SETTINGS_PAGE_COMMAND,
  topSettingsSection,
} from "./settings-sections.ts";

test("Settings has six pages and Account, and old section names still open the right one", () => {
  expect(DESKTOP_SETTINGS_NAV_ITEMS.map((item) => item.id)).toEqual([
    "general",
    "appearance",
    "keyboard",
    "devices",
    "models",
    "connectors",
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
  expect(topSettingsSection("add-phone")).toBe("devices");
  expect(topSettingsSection("models")).toBe("models");

  const pages = buildDesktopSettingsPaletteItems(true);
  expect(pages.length).toBe(10);
  expect(buildDesktopSettingsPaletteItems(false).length).toBe(8);
  expect(pages.every((item) => item.primaryCommand === OPEN_SETTINGS_PAGE_COMMAND)).toBe(true);
});

test("NativeTrayBridge maps tray projection items to a native menu", async () => {
  const raw = {
    status: "Online",
    dimmed: false,
    items: [
      { id: "status", label: "Online", enabled: false, action: "none" },
      { id: "open-sigo", label: "Open Sigo", enabled: true, action: "open-window" },
      {
        id: "desktop-update-action",
        label: "Download Update",
        enabled: true,
        action: "update-download",
      },
      { id: "turn-off", label: "Turn off", enabled: true, action: "turn-off" },
      { id: "separator", label: "---", enabled: false, action: "none" },
      { id: "quit-sigo", label: "Quit Sigo", enabled: true, action: "quit" },
    ],
  };
  const parsed = parseTrayProjection(raw);
  expect(parsed?.status).toBe("Online");

  const events: string[] = [];
  const menu = buildNativeTrayMenuItems(parsed!, {
    onOpenWindow: () => events.push("open-window"),
    onNewAgent: () => events.push("new-agent"),
    onSignIn: () => events.push("sign-in"),
    onClickItem: (id) => events.push(`click:${id}`),
    onUpdateAction: (action) => events.push(`update:${action}`),
    onQuit: () => events.push("quit"),
  });

  // Status item is disabled, and update actions accompany the existing tray commands.
  expect(menu.length).toBe(6);
  const first = menu[0];
  expect(first && "disabled" in first ? first.disabled : false).toBe(true);
  const openItem = menu[1];
  if (openItem && "onSelect" in openItem && openItem.onSelect) openItem.onSelect();
  const updateItem = menu[2];
  if (updateItem && "onSelect" in updateItem && updateItem.onSelect) updateItem.onSelect();
  expect(events).toEqual(["open-window", "click:open-sigo", "update:update-download"]);

  // Equal-state menu projections keep an identical commit signature; real changes differ.
  const baselineSignature = buildTrayCommitSignature("Sigo - Online", menu);
  expect(
    buildTrayCommitSignature(
      "Sigo - Online",
      buildNativeTrayMenuItems(parsed!, {
        onOpenWindow: () => {},
        onNewAgent: () => {},
        onSignIn: () => {},
        onClickItem: () => {},
        onUpdateAction: () => {},
        onQuit: () => {},
      }),
    ),
  ).toBe(baselineSignature);
  expect(buildTrayCommitSignature("Sigo - Offline", menu)).not.toBe(baselineSignature);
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

  await app.press("id:desk-settings-nav-devices");
  await app.waitFor("id:desk-settings-page-devices");
  expect(app.shows("id:desk-settings-back")).toBe(false);
  await app.press("id:desk-settings-devices-add-phone");
  await app.waitFor("id:desk-settings-page-add-phone");
  expect(app.accessibility("id:desk-settings-nav-devices")?.selected).toBe(true);
  await app.press("id:desk-settings-back");
  await app.waitFor("id:desk-settings-page-devices");

  await app.press("id:desk-settings-nav-account");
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
  expect(app.shows("id:desk-settings-nav-devices")).toBe(false);

  expect(app.shows("text:webviews:1")).toBe(true);
  await app.window("fixture").pressClose();
});

test("General speaks of the sigo command only when it is not installed", async () => {
  for (const [view, reason] of [
    ["commandTaken", "Another program named sigo is in ~/.local/bin. Move it, then try again."],
    ["commandMissing", "Check that Sigo can write to ~/.local/bin, then try again."],
  ] as const) {
    const app = await open("./SettingsDialog.fixture.tsx", {
      platform: "macos",
      storage: { sigo_fixture_state: JSON.stringify({ view }) },
    });
    await app.waitFor(reason);
    await app.press("id:desk-settings-general-command-retry");
  }
  const app = await open("./SettingsDialog.fixture.tsx", { platform: "macos" });
  await app.waitFor("id:desk-settings-general-advanced");
  expect(app.shows("id:desk-settings-general-command")).toBe(false);
});
