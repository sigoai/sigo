import { expect, open, test } from "nsh/test";

const SIDEBAR = { width: 232, height: 900 };

test("Bots that cannot be read say so in their place, and Try again asks again", async () => {
  const app = await open("./DeskSidebar.unavailable.fixture.tsx", SIDEBAR);

  expect(app.texts()).toContain("Bots unavailable");
  // An empty list would claim that there are no Bots yet.
  expect(app.texts()).not.toContain("They work while you are away.");
  await app.press("id:sidebar-bots-unavailable-action");
  expect(app.texts()).toContain("retry Bots");

  await app.press("id:works");
  expect(app.texts()).not.toContain("Bots unavailable");
  expect(app.texts()).toContain("They work while you are away.");
});

test("Migration drift leads to Settings of this computer, where its command can be copied", async () => {
  const app = await open("./DeskSidebar.unavailable.fixture.tsx", SIDEBAR);

  await app.press("id:needs-fix");
  expect(app.texts()).toContain("Bots unavailable");
  expect(app.texts()).toContain("Open Settings");
  await app.press("id:sidebar-bots-unavailable-action");
  expect(app.texts()).toContain("settings general");

  await app.press("id:needs-update");
  expect(app.texts()).toContain("Update Sigo on this computer to use them.");
});

test("known Bots stay listed under the notice", async () => {
  const app = await open("./DeskSidebar.unavailable.fixture.tsx", SIDEBAR);

  await app.press("id:known");
  expect(app.texts()).toContain("Bots unavailable");
  expect(app.shows("id:sidebar-row-bot:bot-iris")).toBe(true);
});

test("a failing Inbox has its own notice and leaves the Bots alone", async () => {
  const app = await open("./DeskSidebar.unavailable.fixture.tsx", SIDEBAR);

  await app.press("id:works");
  await app.press("id:terminals");
  await app.press("id:inbox-fails");
  expect(app.texts()).toContain("Inbox unavailable");
  expect(app.texts()).not.toContain("Bots unavailable");
  await app.press("id:sidebar-inbox-unavailable-action");
  expect(app.texts()).toContain("retry Inbox");
});
