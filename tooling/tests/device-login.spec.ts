import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import { fakeGitHub } from "../../apps/server/test/fake-github.ts";
import { routeGitHub, signInAs, startAccountSite, type AccountSite } from "./account-fixture.ts";
import { runLogin } from "./host-daemon-fixture.ts";

// `sigo login`: real Host daemon CLI requests a device code, the user approves on the Web confirmation page,
// and the Environment appears in Settings > Devices once linked to the Account.
// The Service is a local Worker (Miniflare + applied migrations) with GitHub mocked. CLI polls at the 5s interval returned by the Service.

let site: AccountSite | undefined;
let root: string | undefined;
let login: ReturnType<typeof runLogin> | undefined;

test.afterEach(async () => {
  login?.stop();
  await site?.dispose();
  if (root) rmSync(root, { recursive: true, force: true });
  site = undefined;
  root = undefined;
  login = undefined;
});

function startLogin(service: URL) {
  root = mkdtempSync("/tmp/hb-login-");
  login = runLogin({
    ...process.env,
    HOME: root,
    SIGO_STATE_DIR: join(root, "state"),
    SIGO_SERVICE_ORIGIN: service.origin,
    SIGO_COMPUTER_NAME: "Studio",
  });
  return login;
}

async function openConfirmation(page: Page, cli: ReturnType<typeof runLogin>) {
  const url = await cli.verification;
  // Confirmation URL issued by the Service is Web's `/device?service=...&user_code=...`.
  expect(url.pathname).toBe("/device");
  expect(url.searchParams.get("service")).toBe(site?.service.origin.origin);
  const code = url.searchParams.get("user_code") ?? "";
  expect(code).toMatch(/^[A-Z2-9]{8}$/);
  // Short code shown in the terminal matches the confirmation page (XXXX-XXXX).
  const shown = `${code.slice(0, 4)}-${code.slice(4)}`;
  expect(cli.output()).toContain(shown);
  await page.goto(url.href);
  return shown;
}

test.setTimeout(60_000);

test("Devices links a server by code and refreshes the quota", async ({ page }) => {
  site = await startAccountSite();
  const account = await createTestAccount(await site.service.d1());
  await signInAs(page, site.service, account.sessionToken);
  const cli = startLogin(site.service.origin);
  const code = (await cli.verification).searchParams.get("user_code") ?? "";
  await page.goto(site.entry + "&settings=devices");
  const settings = page.getByRole("dialog", { name: "Settings" });
  await expect(settings.getByText("0 of 3")).toBeVisible();
  await settings.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("menuitem", { name: "Server without a screen…" }).click();
  const dialog = page.getByRole("dialog", { name: "Add a server without a screen" });
  await expect(dialog.getByLabel("Code")).toBeFocused();
  await dialog.getByLabel("Code").fill("bad");
  const add = dialog.getByRole("button", { name: "Add server" });
  const shortcut = process.platform === "darwin" ? "Meta+Enter" : "Control+Enter";
  await expect(add).toHaveAttribute("aria-keyshortcuts", shortcut);
  await dialog.getByLabel("Code").press(shortcut);
  await expect(dialog.getByRole("alert")).toContainText("No server shows this code");
  await dialog.getByLabel("Code").fill(code.slice(0, 4) + "-" + code.slice(4));
  await dialog.getByRole("button", { name: "Add server" }).click();
  await expect(dialog).toBeHidden();
  const result = await cli.exit;
  expect(result.code, result.output).toBe(0);
  await expect(settings.getByRole("button", { name: "Studio" })).toBeVisible({ timeout: 15_000 });
  await expect(settings.getByText("1 of 3")).toBeVisible();
});

test("signing in via GitHub then confirming the device code links the computer and lists it offline", async ({
  page,
}) => {
  const github = fakeGitHub();
  site = await startAccountSite({ github });
  await routeGitHub(page, github);
  const cli = startLogin(site.service.origin);
  const code = await openConfirmation(page, cli);

  await expect(page.getByRole("heading", { name: "Sign in to Sigo" })).toBeVisible();
  await page.getByRole("button", { name: "Continue with GitHub" }).click();

  await expect(
    page.getByRole("heading", { name: "Confirm sign-in for this computer" }),
  ).toBeVisible();
  // Returns to the original confirmation URL with the device code intact.
  expect(new URL(page.url()).pathname).toBe("/device");
  await expect(page.getByLabel("Device code")).toHaveText(code);
  await expect(page.getByRole("main")).toContainText("Ada Lovelace");
  await page.getByRole("button", { name: "Confirm sign-in" }).click();
  await expect(page.getByRole("heading", { name: "Confirmed" })).toBeVisible();

  const result = await cli.exit;
  expect(result.code, result.output).toBe(0);
  expect(result.output).toContain("This computer is linked to account Ada Lovelace");

  await page.getByRole("link", { name: "Open Devices" }).click();
  await expect(page.getByRole("heading", { name: "Devices" })).toBeVisible();
  // The isolated CLI state directory identifies this as a development instance.
  const list = page.getByRole("list", { name: "Development" });
  await expect(list.getByRole("listitem")).toHaveCount(1);
  await expect(list.getByRole("listitem")).toContainText("Studio");
  await expect(list.getByRole("listitem")).toContainText("Offline");
  await expect(page.getByText("1 of 3")).toBeVisible();
  // "Open Devices" navigates back to `/` without user_code.
  expect(new URL(page.url()).pathname).toBe("/");
  expect(new URL(page.url()).searchParams.has("user_code")).toBe(false);
});

test("reaching the computer quota warns on confirmation and CLI reports it was not linked", async ({
  page,
}) => {
  site = await startAccountSite({ bindings: { SIGO_ENVIRONMENT_QUOTA: "1" } });
  const d1 = await site.service.d1();
  const account = await createTestAccount(d1, { name: "grace" });
  await d1
    .prepare(
      "INSERT INTO environment_links (environment_id, account_id, public_key, name, linked_at) VALUES (?, ?, ?, ?, ?)",
    )
    .bind(crypto.randomUUID(), account.accountId, "k".repeat(87), "home-mini", Date.now())
    .run();
  await signInAs(page, site.service, account.sessionToken);
  const cli = startLogin(site.service.origin);
  await openConfirmation(page, cli);

  await expect(page.getByRole("alert")).toContainText("Computer limit reached (1 / 1)");
  await page.getByRole("button", { name: "Confirm sign-in" }).click();
  const result = await cli.exit;
  expect(result.code, result.output).toBe(1);
  expect(result.output).toContain("Account grace has reached its computer limit (1 / 1)");

  await page.getByRole("link", { name: "Open Devices" }).click();
  await expect(page.getByRole("list", { name: "Computers" }).getByRole("listitem")).toHaveText(
    /home-mini/,
  );
  await expect(page.getByText("1 of 1")).toBeVisible();
});

test("denying on the confirmation page causes CLI to report denial and exit", async ({ page }) => {
  site = await startAccountSite();
  const account = await createTestAccount(await site.service.d1());
  await signInAs(page, site.service, account.sessionToken);
  const cli = startLogin(site.service.origin);
  await openConfirmation(page, cli);

  await page.getByRole("button", { name: "Not me, deny" }).click();
  await expect(page.getByRole("heading", { name: "Denied" })).toBeVisible();
  const result = await cli.exit;
  expect(result.code, result.output).toBe(1);
  expect(result.output).toContain("Sign-in was denied");
});
