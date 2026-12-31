import { type App, expect, open, test } from "nsh/test";

const PROGRESS = "id:sidebar-update-progress";
const OFFER = "id:sidebar-update-offer";
const READY = "id:sidebar-update-ready";

const openSidebar = () =>
  open("./DeskSidebar.update.fixture.tsx", { width: 720, height: 700, platform: "macos" });

/** What stands between Tasks and Settings. */
const atTheFoot = (app: App) => [PROGRESS, OFFER, READY].filter((id) => app.shows(id));
const says = (app: App, id: string) => app.accessibility(id)?.label;

test("the foot says nothing about updates until there is one", async () => {
  const app = await openSidebar();
  expect(atTheFoot(app)).toEqual([]);
  for (const step of ["Checking", "Current", "FailCheck", "FailDownload", "Restarting"]) {
    await app.press(step);
    expect(atTheFoot(app)).toEqual([]);
  }
});

test("a download is a ring that says how far it is and leads to Settings", async () => {
  const app = await openSidebar();
  await app.press("Download10");
  await app.waitFor(PROGRESS);
  expect(says(app, PROGRESS)).toBe("Downloading Sigo 0.2.0, 10%");
  await app.press("Download45");
  await app.waitUntil(() => says(app, PROGRESS) === "Downloading Sigo 0.2.0, 45%");
  await app.press(PROGRESS);
  await app.waitFor("Last: settings general");
  await app.press("Prepare");
  await app.waitUntil(() => says(app, PROGRESS) === "Preparing Sigo 0.2.0");
  expect(atTheFoot(app)).toEqual([PROGRESS]);
});

test("a ready version waits as Update, and a press restarts Sigo", async () => {
  const app = await openSidebar();
  await app.press("Ready");
  await app.waitFor(READY);
  expect(atTheFoot(app)).toEqual([READY]);
  expect(app.shows("Update")).toBe(true);
  expect(says(app, READY)).toBe("Restart to update to Sigo 0.2.0");
  await app.press(READY);
  await app.waitFor("Last: run restart");
});

test("a version that does not download by itself is an arrow", async () => {
  const app = await openSidebar();
  await app.press("Offer");
  await app.waitFor(OFFER);
  expect(says(app, OFFER)).toBe("Download Sigo 0.2.0");
  await app.press(OFFER);
  await app.waitFor("Last: run update");
  // The same arrow, when Sigo cannot replace itself.
  await app.press("Page");
  await app.press(OFFER);
  await app.waitFor("Last: run openPage");
});

test("a failure that Sigo does not repeat by itself can be tried again", async () => {
  const app = await openSidebar();
  await app.press("FailInstall");
  await app.waitFor(OFFER);
  expect(says(app, OFFER)).toBe("Could not install the update. Try again");
  await app.press("ByHand");
  await app.press("FailDownload");
  await app.waitUntil(() => says(app, OFFER) === "Could not download the update. Try again");
  await app.press(OFFER);
  await app.waitFor("Last: run update");
});

test("the foot is empty while the notice that stays has the action", async () => {
  for (const step of ["Wait", "Require", "Off"]) {
    const app = await openSidebar();
    await app.press("Ready");
    await app.waitFor(READY);
    await app.press(step);
    await app.waitUntil(() => atTheFoot(app).length === 0);
  }
});

test("Settings stays where it is, signed in or out", async () => {
  const app = await openSidebar();
  const settings = () => app.layout("id:sidebar-settings")?.x;
  const before = settings();
  expect(before === undefined).toBe(false);
  for (const step of ["Download45", "Offer", "Ready", "SignOut"]) {
    await app.press(step);
    expect(settings()).toBe(before);
  }
  await app.waitFor("id:sidebar-sign-in");
  expect(app.shows(READY)).toBe(true);
});
