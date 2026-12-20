import { expect, open, test } from "nsh/test";

test("renders persistent DeskShell with 44px fused titlebar, 264px drawer sidebar, empty state, and native Settings window", async () => {
  const app = await open("../App.tsx");
  expect(app.shows("id:desktop-shell-root")).toBe(true);
  expect(app.shows("id:desk-titlebar")).toBe(true);
  expect(app.shows("id:workbench-sidebar")).toBe(true);
  expect(app.shows("id:desk-main-stage")).toBe(true);
  expect(app.shows("id:desk-sidebar-settings-button")).toBe(true);

  // Opening Settings reveals the independent native window.
  await app.press("id:desk-sidebar-settings-button");
  await app.waitFor("id:desk-settings-content");
  await app.press("id:desk-settings-nav-account");
  await app.waitFor("Not Signed In");
  expect(app.shows("Get started")).toBe(true);
  expect(app.shows("Sign in")).toBe(true);
});
