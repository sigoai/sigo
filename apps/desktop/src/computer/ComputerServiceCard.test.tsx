import { expect, open, test } from "nsh/test";

import { makeFixtureComputerSnapshot } from "../shell/fixture-snapshots.ts";
import { hasComputerNotice } from "./computer-format.ts";

test("computer notice covers every actionable recovery phase and failure", () => {
  const healthy = makeFixtureComputerSnapshot();
  expect(hasComputerNotice(healthy)).toBe(false);
  for (const servicePhase of ["attention", "startFailed", "updateDesktop", "updateComputer"]) {
    expect(hasComputerNotice({ ...healthy, servicePhase })).toBe(true);
  }
  expect(hasComputerNotice({ ...healthy, actionError: "Could not connect" })).toBe(true);
  expect(hasComputerNotice({ ...healthy, degradedCount: 1 })).toBe(true);
});

test("This computer shows the service status while General owns Startup", async () => {
  const app = await open("../../App.tsx", { platform: "macos" });
  await app.press("id:desk-sidebar-settings-button");
  await app.waitFor("id:desk-settings-page-general");
  expect(app.shows("Start in the background at login")).toBe(true);
  await app.press("id:desk-settings-nav-computer");
  await app.waitFor("id:desktop-computer-status");
  expect(app.shows("Start in the background at login")).toBe(false);
  await app.window("settings").pressClose();
});

test("failed startup displays diagnostics, copies details, and opens independent Settings", async () => {
  const app = await open("./StartupRecoveryView.fixture.tsx", { platform: "macos" });
  await app.waitFor("Workbench unavailable");
  expect(app.windowIds()).toEqual(["main"]);
  expect(app.shows("Sigo 0.4.0 failed to start 4 times")).toBe(true);
  expect(app.shows("store_corrupt")).toBe(true);
  await app.press("Copy details");
  expect(app.clipboard()).toContain(
    "Sigo 0.4.0 failed to start 4 times | Could not open the database. | store_corrupt | 2026-12-17T06:02:00.000Z",
  );
  await app.press("id:desktop-recovery-settings");
  await app.waitFor("id:desk-settings-page-general");
  expect(app.windowIds()).toEqual(["main", "settings"]);
  await app.window("settings").pressClose();
  expect(app.windowIds()).toEqual(["main"]);
  expect(app.shows("Go online")).toBe(true);
  await app.keyboard.press("mod+,");
  await app.waitFor("id:desk-settings-page-general");
  expect(app.windowIds()).toEqual(["main", "settings"]);
  await app.window("settings").pressClose();
});

test("version mismatches show the matching recovery action", async () => {
  for (const [state, label, action] of [
    ["updateDesktop", "Desktop needs an update", "Update Desktop"],
    ["updateComputer", "This computer needs an update", "Update this computer"],
    ["external", "This computer needs an update", "Try again"],
  ] as const) {
    const app = await open("./StartupRecoveryView.fixture.tsx", {
      storage: { recoveryState: state },
    });
    await app.waitFor(label);
    expect(app.shows(action)).toBe(true);
    expect(app.shows("Go online")).toBe(false);
  }
});
