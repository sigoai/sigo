import { expect, open, test } from "nsh/test";

import { makeFixtureComputerSnapshot } from "../shell/fixture-snapshots.ts";
import { describeReach, describeService, hasComputerNotice } from "./computer-format.ts";

test("computer notice covers every actionable recovery phase and failure", () => {
  const healthy = makeFixtureComputerSnapshot();
  expect(hasComputerNotice(healthy)).toBe(false);
  for (const service of [
    { kind: "unreachable", lostAtMs: 1 },
    { kind: "startFailed", attempts: 4, damaged: false, details: "" },
    { kind: "updateFailed", terminalsOpen: true, details: "" },
    { kind: "blocked", terminalsOpen: true },
    { kind: "updateDesktop" },
  ] as const) {
    expect(hasComputerNotice({ ...healthy, service })).toBe(true);
  }
  expect(hasComputerNotice({ ...healthy, actionError: "Could not connect" })).toBe(true);
  expect(hasComputerNotice({ ...healthy, degradedCount: 1 })).toBe(true);
});

test("General holds this computer, and Start at login can be turned on", async () => {
  const app = await open("../../App.tsx", { platform: "macos" });
  await app.press("id:navigation-settings");
  await app.waitFor("id:desktop-computer-reach");
  const startsAtLogin = () =>
    app.accessibility("id:desk-settings-general-login-switch")?.checked === "true";
  expect(startsAtLogin()).toBe(false);
  await app.press("id:desk-settings-general-login-switch");
  await app.waitUntil(startsAtLogin);
  expect(app.shows("id:desktop-login-item-note")).toBe(false);
  await app.window("settings").pressClose();
});

test("Start at login says why it is off and leads to Login Items", async () => {
  for (const [loginItemIssue, note] of [
    ["needsApproval", "Allow Sigo in System Settings to use this."],
    ["turnOnFailed", "macOS did not turn this on. Try again, or add Sigo in Login Items."],
  ] as const) {
    const app = await open("../settings/SettingsDialog.fixture.tsx", {
      platform: "macos",
      storage: { sigo_fixture_state: JSON.stringify({ loginItemIssue }) },
    });
    await app.waitFor(note);
    await app.press("id:desktop-login-item-settings");
    expect(app.shows("id:desktop-computer-error")).toBe(false);
  }
});

test("the switch shows what the person asked for", () => {
  expect(describeReach({ kind: "turnedOff" }).on).toBe(false);
  expect(describeReach({ kind: "starting" })).toEqual({ on: true, note: "Starting…" });
  expect(describeReach({ kind: "updating" })).toEqual({ on: true, note: "Updating…" });
  expect(describeReach({ kind: "running" }).note).toBe("Even after you quit Sigo");
});

test("a failed update takes the main window only when the terminals cannot open", () => {
  const failed = { kind: "updateFailed", details: "It timed out." } as const;
  expect(describeService({ ...failed, terminalsOpen: true })?.page).toBe(undefined);
  expect(describeService({ ...failed, terminalsOpen: false })?.page?.shape).toBe("computer");
  expect(describeService({ ...failed, terminalsOpen: true })?.note).toBe(
    "The previous version still runs your terminals.",
  );
});

test("a lost connection says when it was lost", () => {
  const lostAtMs = Date.now() - 12 * 60_000 - 1;
  expect(describeService({ kind: "unreachable", lostAtMs })?.note).toBe(
    "The connection was lost 12 minutes ago. Your terminals here are not affected.",
  );
});

test("every state of the page has the words and the buttons of its board", async () => {
  for (const [state, title, ...buttons] of [
    ["startFailed", "Sigo could not start on this computer", "Try again", "Copy details"],
    ["damaged", "Sigo could not start on this computer", "Try again"],
    ["updating", "Updating Sigo on this computer"],
    ["updateFailed", "Sigo could not finish its update", "Try again", "Copy details"],
    ["blocked", "Allow Sigo to run in the background", "Open Login Items"],
    ["offline", "Sigo is turned off on this computer", "Turn on"],
    ["updateDesktop", "Update Sigo to open your terminals", "Update Sigo"],
  ] as const) {
    const app = await open("./StartupRecoveryView.fixture.tsx", {
      platform: "macos",
      storage: { sigo_fixture_state: JSON.stringify({ state }) },
    });
    await app.waitFor(title);
    const labels = ["Try again", "Copy details", "Open Login Items", "Turn on", "Update Sigo"];
    expect(labels.filter((label) => app.shows(label))).toEqual(
      labels.filter((label) => buttons.some((button) => button === label)),
    );
  }
});

test("Copy details copies what a bug report needs, and Settings opens beside the page", async () => {
  const app = await open("./StartupRecoveryView.fixture.tsx", { platform: "macos" });
  await app.press("Copy details");
  expect(app.clipboard()).toBe("Sigo 0.4.0 | Could not open the database. | store_corrupt");
  await app.keyboard.press("mod+,");
  await app.waitFor("id:desk-settings-page-general");
  expect(app.windowIds()).toEqual(["main", "settings"]);
  expect(app.texts()).toContain("It tried four times. Your files are not affected.");
  await app.window("settings").pressClose();
});
