import { expect, open, test } from "nsh/test";

const FIXTURE = "./OwnerDevicesSection.fixture.tsx";

test("lists devices with their state and answers a new-device notice in one press", async () => {
  const app = await open(FIXTURE);
  await app.waitFor("id:device-iphone");
  expect(app.shows("Online · added with a QR code Nov 2")).toBe(true);
  expect(app.shows("Last seen 3 days ago · signed in just now")).toBe(true);

  await app.press("Not me, revoke");
  await app.waitFor("Calls: revokeNow:chrome");
  await app.waitFor("Restore");
  expect(app.shows("id:device-chrome")).toBe(false);
  expect(app.shows("id:new-device-chrome")).toBe(false);

  await app.press("Restore");
  await app.waitFor("Calls: revokeNow:chrome restore:chrome-0123456789abcdef");
  expect(app.shows("Restore")).toBe(false);
});

test("That's me only clears the notice", async () => {
  const app = await open(FIXTURE);
  await app.waitFor("id:new-device-chrome");
  await app.press("That's me");
  await app.waitFor("Calls: confirm:chrome");
  expect(app.shows("id:new-device-chrome")).toBe(false);
  expect(app.shows("id:device-chrome")).toBe(true);
});

test("Approve sends the code that was shown", async () => {
  const app = await open(FIXTURE);
  await app.waitFor("Pixel 8 requests access");
  expect(app.shows("Check the code on the phone: K7QM-2XFD · expires in 9 min")).toBe(true);
  await app.press("Approve");
  await app.waitFor("Calls: approve:pixel:K7QM-2XFD");
  expect(app.shows("id:device-approval-pixel")).toBe(false);
});

test("the switch says what the current policy does", async () => {
  const app = await open(FIXTURE);
  await app.waitFor("A new device shows a code. It connects after you approve it here");
  await app.press("id:desk-settings-devices-ask");
  await app.waitFor("Off: any device signed in to your account connects right away");
  expect(app.shows("Calls: ask:false")).toBe(true);
});

test("a cancelled revoke is silent, while a changed request is reported", async () => {
  const app = await open(FIXTURE);
  await app.waitFor("id:device-iphone");
  await app.press("Refuse decisions");
  await app.press("label:Revoke iPhone 17 Pro");
  await app.waitFor("Calls: revoke:iphone:iPhone 17 Pro");
  expect(app.shows("id:desk-settings-devices-error")).toBe(false);
  await app.press("Deny");
  await app.waitFor("id:desk-settings-devices-error");
  expect(app.shows("id:device-approval-pixel")).toBe(true);
});

test("an unreachable background service offers Try again", async () => {
  const app = await open(FIXTURE, { storage: { sigo_fixture_unreachable: "true" } });
  await app.waitFor("Couldn't read this computer's devices");
  await app.press("Reconnect");
  await app.press("id:desk-settings-devices-retry");
  await app.waitFor("id:device-iphone");
});
