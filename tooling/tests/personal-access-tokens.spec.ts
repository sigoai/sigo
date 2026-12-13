import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";

import { expect, test, type Locator, type Page, type TestInfo } from "@playwright/test";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import { personalAccessTokenListSchema } from "../../contexts/accounts/src/contract.ts";
import { signInAs, startLocalService } from "./account-fixture.ts";
import { startCore } from "./core-fixture.ts";
import { recordDesignShot } from "./design-shot.ts";
import { startLocalEnvironment } from "./local-environment.ts";

// Settings -> Personal access tokens on Web (SIGO-536, board DeskAccessTokens): create a token, see it exactly once,
// confirm it is gone after Done and after reopening Settings, revoke it, and watch the list update. The Service is the
// local API Worker (Miniflare + real D1 migrations); the account session is seeded like Web sign-in.

const TOKEN_PATTERN = /^sigo_pat_[A-Za-z0-9]{36}$/;

function evidence(testInfo: TestInfo, filename: string) {
  const path = process.env.SIGO_EVIDENCE_DIR
    ? join(process.env.SIGO_EVIDENCE_DIR, filename)
    : testInfo.outputPath(filename);
  mkdirSync(dirname(path), { recursive: true });
  return path;
}

/** Records the page as a DeskAccessTokens web state for `pnpm design:conformance` (no-op without SIGO_DESIGN_SHOTS). */
const designShot = (page: Page, view: string, mask: Locator[] = []) =>
  recordDesignShot(
    page,
    { board: "DeskAccessTokens", state: { platform: "web", view }, theme: "dark" },
    { mask },
  );

function settings(page: Page) {
  return page.getByRole("dialog", { name: "Settings", exact: true });
}

test.use({ trace: "off", screenshot: "off", video: "off" });
test.setTimeout(90_000);

test("create a Personal access token, see it once, then revoke it", async ({
  browser,
}, testInfo) => {
  const root = mkdtempSync("/tmp/sigo-pat-settings-");
  const core = await startCore(join(root, "core"), "pat-settings");
  // Board size and theme (DeskAccessTokens preview 1440x900 at 2x, dark) so evidence screenshots compare side by side.
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 2,
    colorScheme: "dark",
  });
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const page = await context.newPage();
  let localEnv: Awaited<ReturnType<typeof startLocalEnvironment>> | undefined;
  let disposeService: (() => Promise<void>) | undefined;
  try {
    localEnv = await startLocalEnvironment({ root, coreSocket: core.socketPath });
    const { service } = await startLocalService({ webOrigin: localEnv.origin });
    disposeService = () => service.dispose();
    const account = await createTestAccount(await service.d1(), { name: "Ada Lovelace" });
    const listTokens = async () =>
      personalAccessTokenListSchema.parse(
        await (
          await service.fetch("/api/auth/personal-access-token/list", {
            headers: { Authorization: `Bearer ${account.sessionToken}` },
          })
        ).json(),
      ).tokens;

    await localEnv.signIn(page);
    await signInAs(page, service, account.sessionToken);
    const workbench = `${localEnv.href}?service=${encodeURIComponent(service.origin.origin)}`;
    await page.goto(`${workbench}&settings=tokens`, { waitUntil: "domcontentloaded" });

    // The section has its own nav item, separate from Account and devices.
    const nav = settings(page).getByRole("navigation", { name: "Settings" });
    await expect(nav.getByRole("link", { name: "Personal access tokens" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    await expect(
      settings(page).getByRole("heading", { name: "No Personal access tokens yet" }),
    ).toBeVisible();
    await page.screenshot({ path: evidence(testInfo, "DeskAccessTokens--web-empty.png") });
    await designShot(page, "empty");

    // Create: default 90 days, then the show-once dialog holds the only copy of the token.
    await settings(page).getByRole("button", { name: "Create token" }).click();
    const create = page.getByRole("dialog", { name: "Create Personal access token" });
    await expect(create.getByRole("radio", { name: "90 days" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    await create.getByLabel("Name").fill("GitHub Actions deploy");
    await page.screenshot({ path: evidence(testInfo, "DeskAccessTokens--web-create.png") });
    await designShot(page, "create");
    await create.getByRole("button", { name: "Create token" }).click();

    const created = page.getByRole("dialog", { name: "Copy your new token" });
    await expect(created).toContainText("You won't be able to see it again.");
    const token = (await created.getByLabel("Personal access token").textContent()) ?? "";
    expect(TOKEN_PATTERN.test(token)).toBe(true);
    const displayed = await created.textContent();
    expect(displayed?.includes(`sigo computer link --token ${token}`)).toBe(true);
    expect(displayed?.includes(`SIGO_TOKEN=${token}`)).toBe(true);
    await created.getByRole("button", { name: "Copy", exact: true }).click();
    expect((await page.evaluate(() => navigator.clipboard.readText())) === token).toBe(true);
    const mask = [created.getByText(token)];
    await page.screenshot({ path: evidence(testInfo, "DeskAccessTokens--web-created.png"), mask });
    await designShot(page, "created", mask);

    // The Service stored it, 90 days out.
    const [stored] = await listTokens();
    expect(stored?.name).toBe("GitHub Actions deploy");
    expect(token.startsWith(stored?.displayPrefix ?? "missing")).toBe(true);
    expect(Math.round(((stored?.expiresAt ?? 0) - (stored?.createdAt ?? 0)) / 86_400_000)).toBe(90);

    // Done: the full token is gone from the page; only the masked prefix remains.
    await created.getByRole("button", { name: "Done" }).click();
    await expect(created).toBeHidden();
    const list = settings(page).getByRole("list", { name: "Personal access tokens" });
    await expect(list.getByRole("listitem")).toHaveCount(1);
    await expect(list).toContainText(`${stored?.displayPrefix}…`);
    await expect(list).toContainText("Never used");
    await expect(settings(page)).toContainText("1 of 50 active");
    expect((await page.content()).includes(token)).toBe(false);
    await page.screenshot({ path: evidence(testInfo, "DeskAccessTokens--web-list.png") });
    await designShot(page, "list");

    // Close and reopen Settings, then reload: still only the prefix.
    await page.getByRole("button", { name: "Close settings" }).click();
    await expect(settings(page)).toBeHidden();
    await page.goto(`${workbench}&settings=tokens`, { waitUntil: "domcontentloaded" });
    await expect(list.getByRole("listitem")).toHaveCount(1);
    expect((await page.content()).includes(token)).toBe(false);

    // Revoke: confirm, then the list returns to the empty state and the Service forgets the token.
    await list.getByRole("button", { name: "Revoke GitHub Actions deploy" }).click();
    const revoke = page.getByRole("alertdialog", { name: "Revoke GitHub Actions deploy?" });
    await expect(revoke).toContainText(
      "Scripts and apps using this token stop working immediately. This can't be undone.",
    );
    await page.screenshot({ path: evidence(testInfo, "DeskAccessTokens--web-revoke.png") });
    await designShot(page, "revoke");
    await revoke.getByRole("button", { name: "Revoke token" }).click();
    await expect(revoke).toBeHidden();
    await expect(
      settings(page).getByRole("heading", { name: "No Personal access tokens yet" }),
    ).toBeVisible();
    expect(await listTokens()).toEqual([]);
    const rejected = await service.fetch("/api/auth/get-session", {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(rejected.status).toBe(401);
  } finally {
    await context.close();
    await localEnv?.dispose();
    await disposeService?.();
    await core.stop();
    rmSync(root, { recursive: true, force: true });
  }
});
