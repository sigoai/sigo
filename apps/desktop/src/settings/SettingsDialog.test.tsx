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
  normalizeDesktopSettingsSection,
  OPEN_SETTINGS_PAGE_COMMAND,
  visibleSettingsNavItems,
} from "./settings-sections.ts";

test("settings section helpers enforce Decision 0160 ten-section order and aliases", () => {
  expect(normalizeDesktopSettingsSection("keyboard", true)).toBe("shortcuts");
  expect(normalizeDesktopSettingsSection("unknown", true)).toBe("general");
  expect(normalizeDesktopSettingsSection("tokens", false)).toBe("account");
  expect(normalizeDesktopSettingsSection("tokens", true)).toBe("tokens");

  const signedInIds = visibleSettingsNavItems(true).map((item) => item.id);
  expect(signedInIds).toEqual([
    "general",
    "shortcuts",
    "terminal",
    "computer",
    "updates",
    "appearance",
    "plan",
    "models",
    "tokens",
  ]);

  const signedOutIds = visibleSettingsNavItems(false).map((item) => item.id);
  expect(signedOutIds).not.toContain("tokens");
  expect(signedOutIds).toContain("plan");
  expect(signedOutIds).toContain("models");

  const paletteItems = buildDesktopSettingsPaletteItems(true);
  expect(paletteItems.length).toBe(10);
  expect(paletteItems.every((item) => item.primaryCommand === OPEN_SETTINGS_PAGE_COMMAND)).toBe(
    true,
  );
  expect(
    paletteItems.some(
      (item) => item.ref.kind === "settings-page" && item.ref.pageId === "terminal",
    ),
  ).toBe(true);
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

test("Settings window navigates all 7 local/account pages, expands Add phone inline, and never creates WebViews", async () => {
  const app = await open("./SettingsDialog.fixture.tsx", { platform: "macos" });
  await app.waitFor("id:desk-settings-content");

  // Default section is General.
  await app.waitFor("id:desk-settings-page-general");
  expect(app.shows("General")).toBe(true);
  expect(app.shows("text:webviews:1")).toBe(true);

  // Switch to Appearance and toggle Light theme live.
  await app.press("id:desk-settings-nav-appearance");
  await app.waitFor("id:desk-settings-page-appearance");
  await app.press("id:desk-settings-theme-light");
  expect(app.shows("text:theme:light")).toBe(true);

  // Switch through Shortcuts, Terminal, This computer, Updates.
  await app.press("id:desk-settings-nav-shortcuts");
  await app.waitFor("id:desk-settings-page-shortcuts");

  await app.press("id:desk-settings-nav-terminal");
  await app.waitFor("id:desk-settings-page-terminal");

  await app.press("id:desk-settings-nav-computer");
  await app.waitFor("id:desk-settings-page-computer");

  await app.press("id:desk-settings-nav-updates");
  await app.waitFor("id:desk-settings-page-updates");

  // Switch to Account and devices and expand Add phone inline (no stacked modal).
  await app.press("id:desk-settings-nav-account");
  await app.waitFor("id:desk-settings-page-account");
  await app.press("id:desk-settings-account-add-phone");
  await app.waitFor("id:desk-add-phone-inline");
  await app.press("id:desk-add-phone-back");
  await app.waitFor("id:desk-settings-account-add-phone");

  // Stage 5 placeholder shows clean content when signed in.
  await app.press("id:desk-settings-nav-plan");
  await app.waitFor("id:desk-settings-page-plan");
  expect(app.shows("id:desk-settings-nav-tokens")).toBe(true);

  // Close button dismisses Settings; toggling signed-out and reopening shows sign-in guidance and hides PAT nav item.
  await app.window("fixture").pressClose();
  await app.press("id:fixture-toggle-signed-in");
  await app.press("id:fixture-open-settings");
  await app.waitFor("id:desk-settings-content");
  await app.press("id:desk-settings-nav-plan");
  await app.waitFor("id:desk-settings-signed-out-plan");
  expect(app.shows("id:desk-settings-nav-tokens")).toBe(false);

  // WKWebView count unchanged throughout Settings open/close/reopen lifecycle.
  expect(app.shows("text:webviews:1")).toBe(true);

  await app.window("fixture").pressClose();
});

test("AddPhoneDialog renders standalone waiting state cleanly", async () => {
  const app = await open("./AddPhoneDialog.fixture.tsx");
  await app.waitFor("id:desk-add-phone-dialog");
  await app.waitFor("id:desk-add-phone-qr");
  await app.waitFor("id:desk-add-phone-waiting");
  expect(app.shows("Add phone")).toBe(true);
});
