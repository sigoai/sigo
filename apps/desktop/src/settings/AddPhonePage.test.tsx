import { expect, open, test } from "nsh/test";

const at = (state: Record<string, string>) => ({
  width: 1440,
  height: 900,
  platform: "macos" as const,
  storage: { sigo_fixture_state: JSON.stringify(state) },
});
const FIXTURE = "./DeskAddPhone.fixture.tsx";

test("Add phone shows its code at once, and says whose account and which computer it is for", async () => {
  const app = await open(FIXTURE, at({ state: "ready" }));
  await app.waitFor("id:desk-add-phone-qr");
  expect(app.shows("It signs in as zio-314 and connects to MacBook Pro.")).toBe(true);
  expect(app.shows("id:desk-add-phone-expiry")).toBe(true);
});

test("after Cancel in the question of macOS, only the button makes a code", async () => {
  const app = await open(FIXTURE, at({ state: "ready", cancel: "true" }));
  await app.waitFor("id:desk-add-phone-create");
  // Which account and computer the code is for (Decision 0161).
  expect(app.shows("It signs in as zio-314 on api.sigo.sh")).toBe(true);
  expect(app.shows("id:desk-add-phone-qr")).toBe(false);
  await app.press("id:desk-add-phone-create");
  await app.waitFor("id:desk-add-phone-qr");
});

test("a code that expired is not made again until someone asks", async () => {
  const app = await open(FIXTURE, at({ state: "problem" }));
  await app.waitFor("id:desk-add-phone-retry");
  expect(app.shows("id:desk-add-phone-qr")).toBe(false);
  await app.press("id:desk-add-phone-retry");
  await app.waitFor("id:desk-add-phone-qr");
});

test("a code past its time is not shown", async () => {
  const app = await open(FIXTURE, at({ state: "late" }));
  await app.waitFor("Checking this computer…");
  expect(app.shows("id:desk-add-phone-qr")).toBe(false);
});

test("Add phone compares the code before it says the phone is connected", async () => {
  const app = await open(FIXTURE, at({ state: "approval" }));
  await app.waitFor("ABCD-EFGH");
  expect(app.shows("iPhone 17 Pro wants to connect")).toBe(true);
  expect(app.shows("id:desk-add-phone-qr")).toBe(false);
  expect(app.shows("label:Step 2 of 3, Approve here, now")).toBe(true);
  await app.press("id:desk-add-phone-approve");
  await app.waitFor("iPhone 17 Pro is connected");
  await app.press("id:desk-add-phone-devices");
  await app.waitFor("Opened: devices");
});

test("a phone can be denied, and a request that changed is reported", async () => {
  const denied = await open(FIXTURE, at({ state: "approval" }));
  await denied.waitFor("id:desk-add-phone-deny");
  await denied.press("id:desk-add-phone-deny");
  await denied.waitFor("This phone was denied");

  const changed = await open(FIXTURE, at({ state: "approval", refuse: "true" }));
  await changed.waitFor("id:desk-add-phone-approve");
  await changed.press("id:desk-add-phone-approve");
  await changed.waitFor("id:desk-add-phone-problem");
  expect(changed.shows("ABCD-EFGH")).toBe(true);
});

test("Try again goes back to the waiting request without another QR code", async () => {
  const app = await open(FIXTURE, at({ state: "reconnecting" }));
  await app.waitFor("id:desk-add-phone-retry-status");
  await app.press("id:desk-add-phone-retry-status");
  await app.waitFor("id:desk-add-phone-approval-code");
  expect(app.shows("id:desk-add-phone-qr")).toBe(false);
});

test("a phone that signed in by itself asks on this page too, in place of the code", async () => {
  const app = await open(FIXTURE, at({ state: "waiting", asks: "true" }));
  await app.waitFor("iPad Air wants to connect");
  expect(app.shows("K7QM-2XFD")).toBe(true);
  expect(app.shows("id:desk-add-phone-qr")).toBe(false);
  await app.press("id:desk-add-phone-approve");
  await app.waitFor("iPad Air is connected");
  await app.press("id:desk-add-phone-add-another");
  await app.waitFor("id:desk-add-phone-qr");

  const denied = await open(FIXTURE, at({ state: "waiting", asks: "true" }));
  await denied.waitFor("iPad Air wants to connect");
  await denied.press("id:desk-add-phone-deny");
  await denied.waitFor("id:desk-add-phone-qr");
});
