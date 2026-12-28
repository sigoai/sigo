import { expect, open, test } from "nsh/test";

const FIXTURE = "./ComputerPlaceNotice.fixture.tsx";
const TITLE = "This computer is not in your account";
const NOTICE = "id:toast-item-computer-place-lost";
const at = (storage: Record<string, string> = {}) => ({
  width: 900,
  height: 600,
  platform: "macos" as const,
  storage,
});

test("a computer that lost its place says so once and leads to Devices", async () => {
  const app = await open(FIXTURE, at());
  await app.press("Replaced");
  await app.waitFor(TITLE);
  expect(app.shows("Another Sigo on it took its place. Terminals here keep working.")).toBe(true);
  await app.press("Open Settings");
  await app.waitFor("Opened: 1");
  await app.waitUntil(() => !app.shows(NOTICE));
  await app.press("Replaced");
  expect(app.shows(NOTICE)).toBe(false);
});

test("it is not said again after a restart, until the computer had its place back", async () => {
  const app = await open(FIXTURE, at({ "sigo.computer.place-lost": "env-local" }));
  await app.press("Starting");
  await app.press("Replaced");
  expect(app.shows(NOTICE)).toBe(false);
  await app.press("In account");
  await app.press("Replaced");
  await app.waitFor(TITLE);
  // The place is back, so the notice is no longer true.
  await app.press("In account");
  await app.waitUntil(() => !app.shows(NOTICE));
});

test("it can be closed by hand", async () => {
  const app = await open(FIXTURE, at());
  await app.press("Replaced");
  await app.waitFor(TITLE);
  await app.press("label:Close message");
  await app.waitUntil(() => !app.shows(NOTICE));
  expect(app.shows("Opened: 1")).toBe(false);
});

test("it waits for somebody to look at the main window", async () => {
  const app = await open(FIXTURE, at());
  await app.press("Focus");
  await app.press("Replaced");
  expect(app.shows(NOTICE)).toBe(false);
  await app.press("Focus");
  await app.waitFor(TITLE);
});

test("signing in while the place is taken opens Devices once and says nothing else", async () => {
  const app = await open(FIXTURE, at());
  await app.press("Taken at sign-in");
  await app.waitFor("Opened: 1");
  await app.press("Taken at sign-in");
  expect(app.shows("Opened: 1")).toBe(true);
  expect(app.shows(NOTICE)).toBe(false);
});
