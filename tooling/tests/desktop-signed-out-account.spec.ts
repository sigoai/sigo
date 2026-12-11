import { mkdtempSync, rmSync } from "node:fs";

import { expect, test, type ElectronApplication } from "@playwright/test";

import {
  DESKTOP_CALLBACK_URL,
  DESKTOP_SIGN_IN_COMPUTER_PARAM,
} from "#test-fixtures/accounts-contract";

import { followDesktopSignIn } from "../../apps/server/test/desktop.ts";
import { fakeGitHub } from "../../apps/server/test/fake-github.ts";
import { startAccountSite, type AccountSite } from "./account-fixture.ts";
import { launchDesktop } from "./desktop-fixture.ts";

// SIGO-403 / Decision 0080: Desktop signed-out sidebar entries (DeskShell bots=signedOut), signed-out Settings nav
// account card (DeskSettingsNav signedIn=false), and Account and devices sign-in phases (DeskDevices signedOut,
// signingIn with Open browser again / Cancel, failed with inline error / Try again, and post-sign-in staying on
// the Account page without auto-resuming). The cliLinked phase is covered in desktop-linked-account.spec.ts.

let site: AccountSite | undefined;
let root: string | undefined;
let app: ElectronApplication | undefined;

test.afterEach(async () => {
  await app?.close();
  await site?.dispose();
  if (root) rmSync(root, { recursive: true, force: true });
  app = undefined;
  site = undefined;
  root = undefined;
});

test("desktop signed-out sidebar and Account phases: signedOut, signingIn, failed, and post-sign-in stay on Account page @desktop", async () => {
  test.skip(process.env.SIGO_TEST_DESKTOP !== "1", "Requires a graphical session for Electron.");
  test.setTimeout(120_000);
  root = mkdtempSync("/tmp/sigo-403-");
  const github = fakeGitHub();
  site = await startAccountSite({ github });
  const { service } = site;

  app = await launchDesktop(root, service.origin, {
    env: { SIGO_COMPUTER_NAME: "Studio MacBook" },
  });
  const window = await app.firstWindow({ timeout: 10_000 });
  const sidebar = window.getByRole("complementary", { name: "Sidebar" });
  const footer = window.getByLabel("Footer");

  // Signed-out sidebar: Bots section stays visible with no Bots, one "Sign in to create Bots" link, and "+" button.
  await expect(sidebar.getByRole("link", { name: "Sign in to create Bots" })).toBeVisible({
    timeout: 20_000,
  });
  await expect(sidebar.locator('[data-slot="bot-row"]')).toHaveCount(0);
  await expect(sidebar.getByRole("button", { name: "New Bot" })).toBeVisible();
  await expect(footer.getByRole("link", { name: "Add phone" })).toBeVisible();
  await expect(footer.getByRole("link", { name: /Account and devices/ })).toBeVisible();
  await expect(footer.getByRole("link", { name: "Workspaces" })).toHaveCount(0);

  const expectSignedOutAccountPage = async () => {
    const dialog = window.getByRole("dialog", { name: "Settings" });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("heading", { name: "Account and devices" })).toBeVisible();
    await expect(dialog.getByRole("heading", { name: "Not Signed In" })).toBeVisible();
    const nav = dialog.getByRole("navigation", { name: "Settings" });
    const navCard = nav.getByRole("link", { name: "Not Signed In Account" });
    await expect(navCard).toBeVisible();
    await expect(navCard).toHaveAttribute("aria-current", "page");
    await expect(navCard).not.toContainText("Pro");
    await expect(nav.getByRole("link", { name: "Account and devices" })).toHaveCount(0);
    return dialog;
  };

  // Entry 1: "Sign in to create Bots" opens Settings -> Account.
  await sidebar.getByRole("link", { name: "Sign in to create Bots" }).click();
  await expectSignedOutAccountPage();
  await window.getByRole("button", { name: "Close settings" }).click();

  // Entry 2: Bots "+" button opens Settings -> Account (does not open New Bot dialog).
  await sidebar.getByRole("button", { name: "New Bot" }).click();
  await expectSignedOutAccountPage();
  await expect(window.getByRole("dialog", { name: "New Bot" })).toHaveCount(0);
  await window.getByRole("button", { name: "Close settings" }).click();

  // Entry 3: Footer "Account and devices" opens Settings -> Account.
  await footer.getByRole("link", { name: /Account and devices/ }).click();
  await expectSignedOutAccountPage();
  await window.getByRole("button", { name: "Close settings" }).click();

  // Entry 4: Footer "Add phone" opens Settings -> Account directly (does not open Add phone dialog).
  await footer.getByRole("link", { name: "Add phone" }).click();
  const dialog = await expectSignedOutAccountPage();
  await expect(window.getByRole("dialog", { name: "Add phone" })).toHaveCount(0);

  // Phase 1 (signedOut): single Sign in button, no provider buttons, Server row shown, Computers/Devices hidden.
  const account = dialog.getByRole("region", { name: "Account" });
  await expect(account).toContainText("Get started");
  await expect(account.getByRole("button", { name: "Sign in" })).toBeVisible();
  await expect(account.getByRole("button", { name: /GitHub/i })).toHaveCount(0);
  await expect(account.getByRole("button", { name: /Google/i })).toHaveCount(0);
  await expect(account).toContainText("Server");
  await expect(account).toContainText("Official · accounts and relay run on Sigo's service");
  await expect(dialog.getByRole("region", { name: "My computers" })).toHaveCount(0);
  await expect(dialog.getByRole("region", { name: "Host daemon" })).toHaveCount(0);
  await expect(
    dialog.getByRole("region", { name: "Devices that can access this computer" }),
  ).toHaveCount(0);

  // Phase 2 (signingIn): Cancel and Open browser again (reuses exact browser URL).
  await account.getByRole("button", { name: "Sign in" }).click();
  await expect(account).toContainText("Finish signing in in your browser");
  await expect(account.getByRole("button", { name: "Cancel" })).toBeVisible();
  await expect(account.getByRole("button", { name: "Open browser again" })).toBeVisible();
  const firstOpened = await app.evaluate(() => [
    ...(Reflect.get(globalThis, "openedUrls") as string[]),
  ]);
  expect(firstOpened).toHaveLength(1);
  // SIGO-552: Desktop attaches the local Computer name (honoring SIGO_COMPUTER_NAME) when opening the browser sign-in flow.
  expect(new URL(firstOpened[0]!).searchParams.get(DESKTOP_SIGN_IN_COMPUTER_PARAM)).toBe(
    "Studio MacBook",
  );
  await account.getByRole("button", { name: "Open browser again" }).click();
  await expect
    .poll(() => app!.evaluate(() => (Reflect.get(globalThis, "openedUrls") as string[]).length))
    .toBe(2);
  const afterReopen = await app.evaluate(() => [
    ...(Reflect.get(globalThis, "openedUrls") as string[]),
  ]);
  expect(afterReopen[1]).toBe(afterReopen[0]);

  // Cancel returns to signedOut.
  await account.getByRole("button", { name: "Cancel" }).click();
  await expect(account.getByRole("button", { name: "Sign in" })).toBeVisible();

  // Phase 3 (failed): error deep link renders inline error + Try again (never an alert dialog).
  await account.getByRole("button", { name: "Sign in" }).click();
  await expect(account).toContainText("Finish signing in in your browser");
  await app.evaluate(({ app: electronApp }, link) => {
    electronApp.emit("open-url", { preventDefault() {} }, link);
  }, `${DESKTOP_CALLBACK_URL}#error=sign_in_failed`);
  await expect(account).toContainText("Sign-in did not finish");
  await expect(account).toContainText(
    "The browser did not return to Sigo. Check your connection, then try again.",
  );
  await expect(account.getByRole("button", { name: "Try again" })).toBeVisible();

  // Retry from failed -> complete sign-in -> Settings stays open on Account page showing signed-in view; nothing auto-resumes.
  await account.getByRole("button", { name: "Try again" }).click();
  await expect(account).toContainText("Finish signing in in your browser");
  const retryUrl = await app.evaluate(() =>
    (Reflect.get(globalThis, "openedUrls") as string[]).at(-1),
  );
  expect(retryUrl).toBeDefined();
  const { deepLink } = await followDesktopSignIn(service, github, retryUrl!);
  await app.evaluate(({ app: electronApp }, link) => {
    electronApp.emit("open-url", { preventDefault() {} }, link);
  }, deepLink);

  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("heading", { name: "Account and devices" })).toBeVisible();
  await expect(account).toContainText("Ada Lovelace");
  await expect(
    dialog.getByRole("navigation", { name: "Settings" }).getByRole("link", {
      name: /Ada Lovelace Account/,
    }),
  ).toBeVisible();
  await expect(dialog.getByRole("region", { name: "My computers" })).toBeVisible({
    timeout: 15_000,
  });
  await expect(
    dialog.getByRole("region", { name: "Devices that can access this computer" }),
  ).toBeVisible();
  // Opening from Add phone earlier did not auto-resume Add phone or New Bot after signing in.
  await expect(window.getByRole("dialog", { name: "Add phone" })).toHaveCount(0);
  await expect(window.getByRole("dialog", { name: "New Bot" })).toHaveCount(0);
});
