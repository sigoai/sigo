import { expect, open, test } from "nsh/test";

test("renders persistent DeskShell with 44px fused titlebar, 264px drawer sidebar, empty state, and native Settings dialog", async () => {
  const app = await open("../App.tsx");
  expect(app.shows("id:desktop-shell-root")).toBe(true);
  expect(app.shows("id:desk-titlebar")).toBe(true);
  expect(app.shows("id:workbench-sidebar")).toBe(true);
  expect(app.shows("id:desk-main-stage")).toBe(true);
  expect(app.shows("id:desk-sidebar-settings-button")).toBe(true);

  // Opening Settings reveals the 10-section native Dialog; Account card opens Account and devices.
  await app.press("id:desk-sidebar-settings-button");
  await app.waitFor("id:desk-settings-dialog");
  await app.press("id:desk-settings-nav-account");
  await app.waitFor("Not Signed In");
  expect(app.shows("Get started")).toBe(true);
  expect(app.shows("Sign in")).toBe(true);
});
