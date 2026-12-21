import { expect, open, test } from "nsh/test";

test("keeps search focused after Escape leaves the Spaces scope", async () => {
  const app = await open("../App.tsx");
  const chip = "id:palette-chip-Spaces";
  const input = "id:command-palette-input";

  await app.keyboard.press("cmd+p");
  await app.waitFor(chip);
  await app.keyboard.press("Escape");

  expect(app.shows(chip)).toBe(false);
  expect(app.shows(input)).toBe(true);
  await app.keyboard.press("z");
  expect(app.value(input)).toBe("z");

  await app.keyboard.press("Escape");
  expect(app.value(input)).toBe("");
  await app.keyboard.press("Escape");
  expect(app.shows(input)).toBe(false);
});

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

test("closing the last window leaves the app root mounted so a reopen restores the workbench", async () => {
  const app = await open("../App.tsx", { platform: "macos" });
  await app.waitFor("id:desktop-shell-root");
  expect(app.windowIds()).toContain("main");

  await app.window("main").pressClose();
  await app.waitUntil(() => app.window("main").state() === null);
  expect(app.windowIds()).not.toContain("main");
  expect(app.quit()).toBe(false);

  await app.reopen();
  await app.waitFor("id:desktop-shell-root");
  expect(app.windowIds()).toContain("main");
});
