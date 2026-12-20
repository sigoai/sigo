import { expect, open, test } from "nsh/test";

test("renders My computers with quota, pending approval verification code, Computer offline, and Remove action only on offline non-self computer", async () => {
  const app = await open("./ComputersPanel.fixture.tsx");

  expect(app.shows("My computers")).toBe(true);
  expect(app.shows("3 of 3 · phones and browsers don't use a slot")).toBe(true);
  expect(app.shows("MacBook Pro")).toBe(true);
  expect(app.shows("This computer · Online")).toBe(true);
  expect(app.shows("vps-tokyo")).toBe(true);
  expect(app.shows("Waiting for approval on this computer")).toBe(true);
  expect(app.shows("Verification code K7QM-2XFD")).toBe(true);
  expect(app.shows("home-mini")).toBe(true);
  expect(app.shows("Computer offline")).toBe(true);
  expect(app.shows("Remove home-mini")).toBe(true);
  expect(app.shows("Remove MacBook Pro")).toBe(false);
  expect(app.shows("Remove vps-tokyo")).toBe(false);

  // Refused state surfaces canonical copy, Retry button (`DP-032`), and removal confirmation (`DP-045`).
  await app.press("Switch to refused state");
  await app.waitFor("This computer refused access");
  expect(app.shows("Retry")).toBe(true);
  expect(app.shows("Remove home-mini?")).toBe(true);
  expect(app.shows("Remove computer")).toBe(true);
});
