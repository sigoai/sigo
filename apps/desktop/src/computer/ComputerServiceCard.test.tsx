import { expect, open, test } from "nsh/test";

import { makeFixtureComputerSnapshot } from "../shell/fixture-snapshots.ts";
import { describeReach, hasComputerNotice } from "./computer-format.ts";

test("computer notice covers every actionable recovery phase and failure", () => {
  const healthy = makeFixtureComputerSnapshot();
  expect(hasComputerNotice(healthy)).toBe(false);
  for (const servicePhase of ["attention", "startFailed", "updateDesktop", "updateComputer"]) {
    expect(hasComputerNotice({ ...healthy, servicePhase })).toBe(true);
  }
  expect(hasComputerNotice({ ...healthy, actionError: "Could not connect" })).toBe(true);
  expect(hasComputerNotice({ ...healthy, degradedCount: 1 })).toBe(true);
});

test("General holds this computer and what is rarely changed", async () => {
  const app = await open("../../App.tsx", { platform: "macos" });
  await app.press("id:desk-sidebar-settings-button");
  await app.waitFor("id:desktop-computer-reach");
  expect(app.shows("Start at login")).toBe(true);
  await app.window("settings").pressClose();
});

test("a CLI-held computer stays online and says where to stop it", () => {
  const running = { ...makeFixtureComputerSnapshot(), servicePhase: "running" };
  expect(describeReach({ ...running, daemonHolder: "cli" })).toEqual({
    on: true,
    locked: true,
    note: "Started from your terminal. Stop it there to go offline",
  });
  expect(describeReach({ ...running, servicePhase: "offline" }).on).toBe(false);
  expect(describeReach({ ...running, servicePhase: "starting" }).note).toBe("Going online…");
});

test("failed startup displays diagnostics, copies details, and opens independent Settings", async () => {
  const app = await open("./StartupRecoveryView.fixture.tsx", { platform: "macos" });
  await app.waitFor("Sigo couldn't start on this computer");
  expect(app.windowIds()).toEqual(["main"]);
  expect(app.texts().join("\n")).toContain("Could not open the database. Failed 4 times");
  await app.press("Copy details");
  expect(app.clipboard()).toContain(
    "Sigo 0.4.0 failed to start 4 times | Could not open the database. | store_corrupt | 2026-12-17T06:02:00.000Z",
  );
  await app.press("id:desktop-recovery-settings");
  await app.waitFor("id:desk-settings-page-general");
  expect(app.windowIds()).toEqual(["main", "settings"]);
  await app.window("settings").pressClose();
  expect(app.windowIds()).toEqual(["main"]);
  expect(app.shows("Try again")).toBe(true);
  await app.keyboard.press("mod+,");
  await app.waitFor("id:desk-settings-page-general");
  expect(app.windowIds()).toEqual(["main", "settings"]);
  await app.window("settings").pressClose();
});

test("a computer service that failed verification says to reinstall Sigo", async () => {
  const app = await open("./StartupRecoveryView.fixture.tsx", {
    storage: { recoveryState: "rejected" },
  });
  await app.waitFor("Sigo couldn't start on this computer");
  expect(app.texts()).toContain(
    "Sigo's computer service is damaged or was changed. Reinstall Sigo, then try again",
  );
  expect(app.shows("Try again")).toBe(true);
  expect(app.shows("Copy details")).toBe(false);
});

test("version mismatches show the matching recovery action", async () => {
  for (const [state, label, action] of [
    ["updateDesktop", "Update Sigo to continue", "Update"],
    ["updateComputer", "This computer needs an update", "Update"],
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
