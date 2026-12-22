import { expect, open, test } from "nsh/test";

test("SidebarBots, Explainers, and Footer render signed-in & signed-out states and keep chrome visible on Web surface navigation", async () => {
  const app = await open("./DeskSidebarBots.fixture.tsx", { platform: "macos" });

  // 1. Startup (SPA not ready yet): Bots and Workspaces are immediately visible, Explainers hidden.
  expect(app.shows("id:workbench-bots-section")).toBe(true);
  expect(app.shows("id:sidebar-bot-row-bot-iris")).toBe(true);
  expect(app.shows("id:sidebar-bot-count-bot-iris")).toBe(true);
  expect(app.shows("id:sidebar-bot-status-bot-pr")).toBe(true);
  expect(app.shows("MacBook Pro offline · 2 queued")).toBe(true);
  expect(app.shows("id:sidebar-bots-paused-toggle")).toBe(true);
  expect(app.shows("Paused 1")).toBe(true);
  expect(app.shows("id:sidebar-bot-row-bot-deps")).toBe(false);
  expect(app.shows("id:sidebar-explainers-entry")).toBe(false);
  expect(app.shows("id:sidebar-footer-signed-in")).toBe(true);
  expect(app.shows("id:sidebar-footer-workspaces")).toBe(true);
  expect(app.shows("id:sidebar-footer-settings-dot")).toBe(true);

  // 2. Expand Paused N section to reveal manually paused Bot.
  await app.press("id:sidebar-bots-paused-toggle");
  await app.waitFor("id:sidebar-bot-row-bot-deps");
  expect(app.shows("Collapse paused")).toBe(true);

  // 3. Click a Bot -> main stage switches to Web surface while sidebar & titlebar stay visible.
  await app.press("id:sidebar-bot-row-bot-iris");
  await app.waitFor("id:fixture-web-surface-stage");
  expect(app.shows("/?bot=bot-iris&env=env-local")).toBe(true);
  expect(app.shows("id:desk-titlebar")).toBe(true);
  expect(app.shows("id:workbench-sidebar")).toBe(true);

  // 4. Click Workspaces in Footer -> switches Web surface to Workspaces while chrome stays visible.
  await app.press("id:sidebar-footer-workspaces");
  expect(app.shows("/?workspaces=ws-personal")).toBe(true);
  expect(app.shows("id:desk-titlebar")).toBe(true);
  expect(app.shows("id:workbench-sidebar")).toBe(true);

  // 5. Bridge reports Explainer summary -> Explainers entry appears with unread dot; clicking opens Web surface.
  await app.press("id:fixture-explainer-ready");
  await app.waitFor("id:sidebar-explainers-entry");
  expect(app.shows("id:sidebar-explainers-unread-dot")).toBe(true);
  await app.press("id:sidebar-explainers-entry");
  expect(app.shows("/?explainers")).toBe(true);
  expect(app.shows("id:desk-titlebar")).toBe(true);
  expect(app.shows("id:workbench-sidebar")).toBe(true);

  // 6. Quota exhausted state displays quota copy and pause indicator.
  await app.press("id:fixture-mode-quota");
  expect(app.shows("Paused · cloud time used up today")).toBe(true);
  expect(app.shows("id:sidebar-bot-paused-icon-bot-iris")).toBe(true);

  // 7. Signed-out state shows `Sign in to create Bots` and 60px signed-out Footer with Account red dot.
  await app.press("id:fixture-mode-signed-out");
  await app.waitFor("id:sidebar-bots-signed-out");
  expect(app.shows("Sign in to create Bots")).toBe(true);
  expect(app.shows("id:sidebar-explainers-entry")).toBe(false);
  expect(app.shows("id:sidebar-footer-signed-out")).toBe(true);
  expect(app.shows("id:sidebar-footer-account")).toBe(true);
  expect(app.shows("id:sidebar-footer-account-dot")).toBe(true);
  expect(app.shows("id:sidebar-footer-add-phone")).toBe(true);

  // 8. Footer opens the independent Settings window. A computer notice directs that window.
  await app.press("id:desk-sidebar-settings-button");
  await app.waitFor("id:desk-settings-content");
  expect(app.windowIds()).toEqual(["fixture", "settings"]);
  await app.window("settings").pressClose();
  await app.press("id:fixture-computer-notice");
  await app.press("id:desk-sidebar-settings-button");
  await app.waitFor("id:desk-settings-page-general");
  expect(app.windowIds()).toEqual(["fixture", "settings"]);
});
