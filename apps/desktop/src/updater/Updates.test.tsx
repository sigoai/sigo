import { expect, open, test } from "nsh/test";

const TOAST = "id:toast-item-desktop-update";
const ACTION = "id:desktop-update-action";
const STANDING = "id:desktop-update-standing";

const start = () =>
  open("./Updates.fixture.tsx", {
    width: 900,
    height: 600,
    platform: "macos",
    clock: {},
  });

test("Settings says what each step of an update is doing", async () => {
  const app = await start();
  await app.waitFor("Sigo 0.1.0");
  expect(app.shows("Up to date")).toBe(false);
  const steps: readonly (readonly [string, string, boolean])[] = [
    ["Current", "Up to date", true],
    ["Checking", "Checking for updates…", false],
    ["Download10", "Downloading 0.2.0, 10%", false],
    ["Download60", "Downloading 0.2.0, 60%", false],
    ["Prepare", "Preparing 0.2.0…", false],
    ["Restarting", "Restarting…", false],
    ["Page", "Sigo 0.2.0 is available", true],
    ["FailCheck", "Could not check for updates. Check your connection.", true],
    ["FailInstall", "Could not install the update. This version keeps running.", true],
  ];
  for (const [step, words, action] of steps) {
    await app.press(step);
    await app.waitFor(words);
    expect(app.shows(ACTION)).toBe(action);
  }
});

test("after an update a notice says so and leaves by itself", async () => {
  const app = await start();
  await app.press("Updated");
  await app.waitFor("Sigo is updated to 0.2.0");
  expect(app.shows("Your agents kept running")).toBe(true);
  expect(app.shows("Release notes")).toBe(true);
  await app.wait(9_000);
  expect(app.shows(TOAST)).toBe(true);
  await app.wait(2_000);
  await app.waitUntil(() => !app.shows(TOAST));
});

test("a ready version waits for somebody to look at the main window", async () => {
  const app = await start();
  await app.press("Focus");
  await app.press("Ready");
  expect(app.shows(TOAST)).toBe(false);
  await app.press("Focus");
  await app.waitFor(TOAST);
});

test("a version that is too old keeps its notice, with the step that is next", async () => {
  const app = await start();
  await app.press("Require");
  await app.waitFor("This version of Sigo is too old");
  await app.press("Download10");
  await app.waitFor("Updating Sigo");
  expect(app.shows("id:desktop-update-standing-action")).toBe(false);
  await app.press("Ready");
  await app.waitFor("id:desktop-update-standing-action");
  // One notice about it is enough.
  expect(app.shows(TOAST)).toBe(false);
});

test("a ready version waits for changes that are not synced, and can be installed anyway", async () => {
  const app = await start();
  await app.press("Unsynced");
  await app.press("Ready");
  await app.waitFor("Waits until 3 changes are synced");
  expect(app.shows("Install anyway")).toBe(true);
  expect(app.shows(STANDING)).toBe(false);
  expect(app.shows(TOAST)).toBe(true);
  await app.press("Wait");
  await app.waitFor("Sigo restarts when 3 changes are synced");
  // One notice at a time (rule M8).
  await app.waitUntil(() => !app.shows(TOAST));
  await app.press("UnsyncedOne");
  await app.waitFor("Sigo restarts when 1 change is synced");
  expect(app.shows("Otherwise you may have to make it again")).toBe(true);
});

test("changes that can no longer sync hold nothing back", async () => {
  const app = await start();
  await app.press("Stopped");
  await app.press("Ready");
  await app.waitFor("3 changes did not sync. You can copy them after the update");
  expect(app.shows("Install anyway")).toBe(false);
  expect(app.shows(STANDING)).toBe(false);
});
