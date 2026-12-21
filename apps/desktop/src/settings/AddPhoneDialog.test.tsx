import { expect, open, test } from "nsh/test";

const fixture = "./AddPhoneDialog.fixture.tsx";

for (const compact of [false, true]) {
  test(`Add phone is centered with accessible actions in a ${compact ? "compact" : "regular"} window`, async () => {
    const app = await open(fixture, {
      platform: "macos",
      storage: {
        sigo_fixture_compact: String(compact),
        sigo_fixture_state: JSON.stringify({ state: "connected" }),
      },
    });

    await app.waitFor("id:desk-add-phone-dialog");
    const window = app.layout("id:desk-add-phone-fixture-window");
    const panel = app.layout("id:desk-add-phone-content");
    const result = app.layout("id:desk-add-phone-connected");
    const account = app.layout("id:desk-add-phone-account-card");
    const close = app.layout("id:desk-add-phone-close");
    const done = app.layout("id:desk-add-phone-done");
    if (!window || !panel || !result || !account || !close || !done) {
      throw new Error("Add phone did not lay out its content and controls");
    }

    expect(Math.abs(window.x + window.width / 2 - panel.x - panel.width / 2)).toBeLessThan(2);
    expect(Math.abs(window.y + window.height / 2 - panel.y - panel.height / 2)).toBeLessThan(2);
    expect(account.y > result.y + result.height).toBe(compact);
    expect(account.x + account.width).toBeLessThan(panel.x + panel.width);
    expect(close.clipped).toBe(false);
    expect(done.clipped).toBe(false);
    expect(app.accessibility("id:desk-add-phone-dialog")?.label).toBe("Add phone");

    if (compact) {
      await app.scroll("id:desk-add-phone-body", 600);
      const scrolledAccount = app.layout("id:desk-add-phone-account-card");
      if (!scrolledAccount) throw new Error("Add phone account summary disappeared");
      expect(scrolledAccount.y).toBeLessThan(account.y);
      expect(app.layout("id:desk-add-phone-close")).toEqual(close);
      expect(app.layout("id:desk-add-phone-done")).toEqual(done);
    }

    await app.keyboard.press("escape");
    expect(app.shows("id:desk-add-phone-dialog")).toBe(false);
  });
}

test("Escape and the close button return keyboard focus to the Add phone trigger", async () => {
  const app = await open(fixture, {
    platform: "macos",
    storage: { sigo_fixture_closed: "true" },
  });
  await app.waitFor("id:desk-add-phone-fixture-trigger");
  await app.keyboard.press("tab");
  await app.keyboard.press("return");
  await app.waitFor("id:desk-add-phone-dialog");

  await app.keyboard.press("escape");
  expect(app.shows("id:desk-add-phone-dialog")).toBe(false);
  await app.keyboard.press("return");
  await app.waitFor("id:desk-add-phone-dialog");

  await app.press("id:desk-add-phone-close");
  expect(app.shows("id:desk-add-phone-dialog")).toBe(false);
  await app.keyboard.press("return");
  await app.waitFor("id:desk-add-phone-dialog");
});

for (const state of ["ready", "expired"]) {
  test(`Add phone only displays a QR after the ${state} action`, async () => {
    const app = await open(fixture, {
      platform: "macos",
      storage: { sigo_fixture_state: JSON.stringify({ state }) },
    });

    const action = state === "ready" ? "id:desk-add-phone-create" : "id:desk-add-phone-retry";
    await app.waitFor(action);
    expect(app.shows("id:desk-add-phone-qr")).toBe(false);
    await app.press(action);
    await app.waitFor("id:desk-add-phone-qr");
  });
}

test("Add phone displays the reviewed code before showing Phone added", async () => {
  const app = await open(fixture, {
    platform: "macos",
    storage: { sigo_fixture_state: JSON.stringify({ state: "approval" }) },
  });
  await app.waitFor("id:desk-add-phone-approval");
  expect(app.shows("id:desk-add-phone-approval-code")).toBe(true);
  expect(app.shows("id:desk-add-phone-qr")).toBe(false);
  expect(app.shows("id:desk-add-phone-connected")).toBe(false);
  await app.press("id:desk-add-phone-approve");
  await app.waitFor("id:desk-add-phone-connected");
});

test("Retry status returns to the pending approval without displaying another QR code", async () => {
  const app = await open(fixture, {
    platform: "macos",
    storage: { sigo_fixture_state: JSON.stringify({ state: "reconnecting" }) },
  });
  await app.waitFor("id:desk-add-phone-retry-status");
  expect(app.shows("id:desk-add-phone-qr")).toBe(false);
  await app.press("id:desk-add-phone-retry-status");
  await app.waitFor("id:desk-add-phone-approval-code");
  expect(app.shows("id:desk-add-phone-qr")).toBe(false);
  expect(app.shows("id:desk-add-phone-connected")).toBe(false);
});
