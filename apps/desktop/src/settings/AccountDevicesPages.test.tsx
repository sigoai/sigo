import { expect, open, test } from "nsh/test";

const DESKTOP = { width: 1440, height: 900, platform: "macos" as const };
const at = (state: Record<string, string>) => ({
  ...DESKTOP,
  storage: { sigo_fixture_state: JSON.stringify(state) },
});

test("Account says who you are and what belongs to you, and its rows open pages", async () => {
  const app = await open("./DeskAccount.fixture.tsx", at({ account: "signedIn" }));
  await app.waitFor("id:desktop-account-signed-in");
  expect(app.shows("zio-314")).toBe(true);
  expect(app.shows("GitHub")).toBe(true);
  // Three computers and three phones or browsers.
  await app.waitFor("label:Devices, 6");
  await app.waitFor("label:Plan, Pro");
  await app.waitFor("label:Personal access tokens, 4");
  await app.press("id:desk-settings-account-devices");
  await app.waitFor("Calls:  Opened: devices");
  await app.press("id:desk-settings-account-more");
  expect(app.menu()?.map((item) => item.label)).toEqual(["Delete account…"]);
});

test("Account names your own server", async () => {
  const app = await open("./DeskAccount.fixture.tsx", at({ selfHost: "true" }));
  await app.waitFor("GitHub · sigo.example.com");
});

test("a new device is answered in one press, either way", async () => {
  const revoked = await open("./DeskAccount.fixture.tsx", at({ notice: "newDevice" }));
  await revoked.waitFor("Pixel 8 just connected. Was that you?");
  await revoked.press("No, revoke");
  await revoked.waitFor("Calls: revokeNow:pixel Opened: ");
  expect(revoked.shows("id:new-device-pixel")).toBe(false);

  const kept = await open("./DeskAccount.fixture.tsx", at({ notice: "newDevice" }));
  await kept.waitFor("id:new-device-pixel");
  await kept.press("Yes");
  await kept.waitFor("Calls: confirm:pixel Opened: ");
  expect(kept.shows("id:new-device-pixel")).toBe(false);
});

test("signed out, Account only offers a way in", async () => {
  const app = await open("./DeskAccount.fixture.tsx", at({ account: "signedOut" }));
  await app.waitFor("Not signed in");
  expect(app.shows("id:desk-settings-account-plan")).toBe(false);
  expect(app.shows("id:desk-settings-account-more")).toBe(false);

  // The server form takes the place of the buttons, and one press leaves it.
  await app.press("id:desktop-account-switch-server-trigger");
  await app.waitFor("id:desktop-account-server-input");
  expect(app.shows("id:desktop-account-sign-in")).toBe(false);
  await app.press("Use the official server");
  await app.waitFor("id:desktop-account-sign-in");
});

test("Account says why sign-in stopped, and what is already linked", async () => {
  const failed = await open("./DeskAccount.fixture.tsx", at({ account: "failed" }));
  await failed.waitFor("The browser didn't come back to Sigo");
  expect(failed.shows("Try again")).toBe(true);
  const linked = await open("./DeskAccount.fixture.tsx", at({ account: "cliLinked" }));
  await linked.waitFor("This computer is already linked to zio-314");
  const signingIn = await open("./DeskAccount.fixture.tsx", at({ account: "signingIn" }));
  await signingIn.waitFor("Open the browser again");
});

test("Devices lists computers, then phones and browsers, and says only what is not normal", async () => {
  const app = await open("./DeskDevices.fixture.tsx", at({}));
  await app.waitFor("id:device-iphone");
  expect(app.shows("3 of 3")).toBe(true);
  expect(app.shows("This computer")).toBe(true);
  expect(app.shows("Offline for 3 days")).toBe(true);
  expect(app.shows("3 days ago")).toBe(true);
  expect(app.shows("Online")).toBe(false);
  // Only a computer that is offline can be removed.
  expect(app.shows("id:computer-more-env-offline")).toBe(true);
  expect(app.shows("id:computer-more-env-tokyo")).toBe(false);
  await app.press("id:desk-settings-devices-add-phone");
  await app.waitFor("Calls:  Opened: add-phone");
});

test("a line stands between two rows of a group, and none above the first", async () => {
  const app = await open("./DeskDevices.fixture.tsx", at({}));
  await app.waitFor("id:device-iphone");
  const lineAbove = (row: string) => app.viewStyle(`id:${row}`)?.borderColors?.[0];
  const line = lineAbove("computer-row-env-tokyo");
  expect(line).toMatch(/^#[0-9a-f]{6}(?!00)/);
  expect(lineAbove("computer-row-env-offline")).toBe(line);
  expect(lineAbove("computer-row-env-local")).toMatch(/00$/);
  expect(lineAbove("device-iphone")).toMatch(/00$/);
});

test("a device is revoked from its menu and restored from Revoked", async () => {
  const app = await open("./DeskDevices.fixture.tsx", at({}));
  await app.waitFor("id:device-iphone");
  await app.press("label:More for iPhone 17 Pro");
  expect(app.menu()?.[0]?.label).toBe("Added with a QR code, Nov 2");
  await app.chooseMenuItem("Revoke…");
  await app.waitFor("Calls: revoke:iphone:iPhone 17 Pro Opened: ");
  expect(app.shows("id:device-iphone")).toBe(false);

  await app.press("id:desk-settings-devices-revoked");
  await app.waitFor("id:desk-settings-page-revoked");
  await app.press("label:Restore old-phone-01");
  await app.waitFor("id:revoked-device-iphone-0123456789abcdef");
  expect(app.shows("id:desk-settings-page-revoked")).toBe(true);
  // Restoring the last one leaves nothing here, so the page closes itself.
  await app.press("label:Restore iphone-01234");
  await app.waitFor("id:desk-settings-page-devices");
  expect(app.shows("id:desk-settings-devices-revoked")).toBe(false);
});

test("Approve sends the code that was shown", async () => {
  const app = await open("./DeskDevices.fixture.tsx", at({ requireApproval: "true" }));
  await app.waitFor("Pixel 8 wants to connect");
  await app.press("Approve");
  await app.waitFor("Calls: approve:pixel:K7QM-2XFD Opened: ");
  expect(app.shows("id:device-approval-pixel")).toBe(false);
  await app.press("id:desk-settings-devices-ask");
  await app.waitFor("Calls: approve:pixel:K7QM-2XFD ask:false Opened: ");
});

test("a new device of another computer names it, and is answered there", async () => {
  const app = await open("./DeskDevices.fixture.tsx", at({ elsewhere: "true" }));
  await app.waitFor("iPad mini wants to connect to vps-tokyo");
  // The one of this computer comes with its own list, not twice.
  expect(app.shows("id:device-approval-pixel")).toBe(false);
  await app.press("label:Approve iPad mini to vps-tokyo with code M4TR-9ZKP");
  await app.waitFor("Calls: approveOn:env-tokyo:ipad:M4TR-9ZKP Opened: ");
  await app.waitUntil(() => !app.shows("id:device-approval-ipad"));
});

test("a cancelled revoke is silent, while a changed request is reported", async () => {
  const app = await open("./DeskDevices.fixture.tsx", at({ requireApproval: "true" }));
  await app.waitFor("id:device-iphone");
  await app.press("Refuse decisions");
  await app.press("label:More for iPhone 17 Pro");
  await app.chooseMenuItem("Revoke…");
  await app.waitFor("Calls: revoke:iphone:iPhone 17 Pro Opened: ");
  expect(app.shows("id:desk-settings-devices-error")).toBe(false);
  await app.press("Deny");
  await app.waitFor("id:desk-settings-devices-error");
  expect(app.shows("id:device-approval-pixel")).toBe(true);
});

test("an unreachable background service offers Try again, and computers still show", async () => {
  const app = await open("./DeskDevices.fixture.tsx", at({ unreachable: "true" }));
  await app.waitFor("Couldn't read this computer's devices");
  expect(app.shows("id:computer-row-env-local")).toBe(true);
  await app.press("Reconnect");
  await app.press("id:desk-settings-devices-retry");
  await app.waitFor("id:device-iphone");
});

for (const [removal, problem] of [
  ["failed", "Couldn't remove it. Check your network, then try again"],
  ["linkChanged", "home-mini signed in again just now. Close this and check the list"],
  ["pending", "Sigo is still disconnecting home-mini. Try again in a moment"],
] as const) {
  test(`removing a computer says what went wrong: ${removal}`, async () => {
    const app = await open("./DeskDevices.fixture.tsx", at({ removal }));
    await app.waitFor("id:computer-more-env-offline");
    await app.press("id:computer-more-env-offline");
    await app.chooseMenuItem("Remove…");
    await app.waitFor("Remove home-mini?");
    await app.press("id:desktop-computer-remove-confirm");
    await app.waitFor(problem);
    await app.press("id:desktop-computer-remove-confirm");
    await app.waitUntil(() => !app.shows("id:desktop-computer-remove-dialog"));
    expect(app.shows("id:computer-row-env-offline")).toBe(false);
  });
}

test("a release build lists development instances under Development, where an offline one can go", async () => {
  const app = await open("./DeskDevices.fixture.tsx", at({ view: "development" }));
  await app.waitFor("id:desktop-development-list");
  expect(app.shows("MacBook Pro (main)")).toBe(true);
  expect(app.shows("Offline for 2 days")).toBe(true);
  // They take a place in the account too.
  expect(app.shows("4 of 10")).toBe(true);
  expect(app.shows("id:computer-more-env-main")).toBe(false);

  await app.press("id:computer-more-env-worktree");
  await app.chooseMenuItem("Remove…");
  await app.press("id:desktop-computer-remove-confirm");
  await app.waitUntil(() => !app.shows("id:computer-row-env-worktree"));
  expect(app.shows("id:computer-row-env-main")).toBe(true);
});

test("without a development instance there is no Development group", async () => {
  const app = await open("./DeskDevices.fixture.tsx", at({}));
  await app.waitFor("id:desktop-computers-list");
  expect(app.shows("id:desktop-development-list")).toBe(false);
});

test("a computer that waits or refused says so on its own row", async () => {
  const app = await open("./DeskDevices.fixture.tsx", at({ computers: "other" }));
  await app.waitFor("Approve this computer there. The code is K7QM-2XFD");
  expect(app.shows("It doesn't let this computer in")).toBe(true);
  await app.press("id:computer-retry-env-refused");
  await app.waitFor("Calls: retry:env-refused Opened: ");
});

test("a computer without a browser is linked with its code", async () => {
  const app = await open("./DeskDevices.fixture.tsx", at({}));
  await app.waitFor("id:desk-settings-devices-more");
  await app.press("id:desk-settings-devices-more");
  await app.chooseMenuItem("Link a computer with a code…");
  await app.waitFor("id:desk-settings-device-code-input");
  expect(app.enabled("id:desk-settings-device-code-approve")).toBe(false);
  await app.press("Deny");
  await app.waitFor("Enter the code that computer shows");
  await app.type("id:desk-settings-device-code-input", "ABCD-2345");
  expect(app.enabled("id:desk-settings-device-code-approve")).toBe(true);
  await app.press("Cancel");
  expect(app.shows("id:desk-settings-device-code-dialog")).toBe(false);
});

test("a computer that is listed twice names the other Sigo and replaces only that one", async () => {
  const app = await open("./DeskDevices.fixture.tsx", at({ view: "listedTwice" }));
  await app.waitFor("This computer is listed twice");
  expect(app.shows("Another Sigo on it is running too, as MacBook Pro 2.")).toBe(true);
  await app.press("Keep this one…");
  await app.waitFor("Replace MacBook Pro 2?");
  await app.press("Cancel");
  expect(app.shows("id:desktop-computer-replace-dialog")).toBe(false);
  await app.waitFor("Calls:  Opened: ");

  await app.press("Keep this one…");
  await app.press("id:desktop-computer-replace-confirm");
  await app.waitFor("Calls: take:g-other refreshed Opened: ");
  await app.waitUntil(() => !app.shows("id:desktop-computer-replace-dialog"));
  expect(app.shows("id:desktop-computer-conflict")).toBe(false);
});

test("a computer that is not in the account is not in its list either", async () => {
  const app = await open("./DeskDevices.fixture.tsx", at({ view: "notInAccount" }));
  await app.waitFor("This computer is not in your account");
  expect(app.shows("Another Sigo running on it has its place.")).toBe(true);
  expect(app.shows("id:computer-row-env-local")).toBe(false);
  expect(app.shows("3 of 3")).toBe(true);

  await app.press("Use this one…");
  await app.press("id:desktop-computer-replace-confirm");
  await app.waitFor("id:computer-row-env-local");
  expect(app.shows("This computer")).toBe(true);
});

test("a replacement that fails says why, and the next press works", async () => {
  const app = await open(
    "./DeskDevices.fixture.tsx",
    at({ view: "notInAccount", replace: "failed" }),
  );
  await app.waitFor("Use this one…");
  await app.press("Use this one…");
  await app.press("id:desktop-computer-replace-confirm");
  await app.waitFor("It was not replaced. Check your network, then try again.");
  // The list refreshes behind the dialog, which stays as it is.
  await app.waitFor("Calls: take:g-other refreshed Opened: ");
  expect(app.shows("It was not replaced. Check your network, then try again.")).toBe(true);
  await app.press("id:desktop-computer-replace-confirm");
  await app.waitUntil(() => !app.shows("id:desktop-computer-replace-dialog"));
});

test("when another Sigo took the place in the meantime, the dialog asks about that one", async () => {
  const app = await open(
    "./DeskDevices.fixture.tsx",
    at({ view: "listedTwice", replace: "changed" }),
  );
  await app.waitFor("Keep this one…");
  await app.press("Keep this one…");
  await app.press("id:desktop-computer-replace-confirm");
  await app.waitFor("Replace Studio?");
  expect(app.shows("Nothing was replaced. Studio has the place now.")).toBe(true);
  await app.press("id:desktop-computer-replace-confirm");
  await app.waitFor("Calls: take:g-other refreshed take:g-next refreshed Opened: ");
});

test("a place that is free again is taken without a question", async () => {
  const app = await open(
    "./DeskDevices.fixture.tsx",
    at({ view: "notInAccount", other: "gone", replace: "full" }),
  );
  await app.waitFor("Another Sigo on it had its place and is gone now.");
  await app.press("Use this one");
  await app.waitFor(
    "Your account has no room for this computer. Remove one first, then try again.",
  );
  await app.press("Use this one");
  await app.waitUntil(() => !app.shows("id:desktop-computer-conflict"));
  await app.waitFor("Calls: take: refreshed take: refreshed Opened: ");
});

test("a computer that must be updated says by when, in place of its state", async () => {
  const app = await open("./DeskDevices.fixture.tsx", at({ view: "updateBy" }));
  await app.waitFor("Update Sigo by Jan 24");
  expect(app.shows("Offline for 3 days")).toBe(false);
});
