import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import { signInAs, startLocalService } from "./account-fixture.ts";
import { startCore } from "./core-fixture.ts";
import { startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";

// Shared Spaces (SIGO-476): open the Spaces view from the sidebar footer, create a Space from the switcher, and see it
// there; a key already used by another of your Spaces is reported by the API Worker. Runs on the protocol fixture core
// unless SIGO_TEST_HC is set; the API Worker is the built Worker on miniflare D1.

const reviewOut = process.env["SIGO_DESIGN_REVIEW_OUT"];

test.describe("Spaces: create and list", () => {
  test.setTimeout(90_000);

  test("creates a Space from the switcher and shows it there", async ({ page }) => {
    const root = mkdtempSync("/tmp/sigo-spaces-");
    const core = await startCore(join(root, "core"), "spaces");
    let localEnv: LocalEnvironment | undefined;
    let disposeService: (() => Promise<void>) | undefined;
    try {
      localEnv = await startLocalEnvironment({ root, coreSocket: core.socketPath });
      const { service } = await startLocalService({ webOrigin: localEnv.origin });
      disposeService = () => service.dispose();
      const account = await createTestAccount(await service.d1(), { name: "Zio" });
      // A Space created through the API, so the dialog must avoid its key and color.
      const seeded = await service.fetch("/v1/spaces", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${account.sessionToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ name: "Payments", key: "PAY", color: "tile-1" }),
      });
      expect(seeded.status).toBe(201);

      await localEnv.signIn(page);
      await signInAs(page, service, account.sessionToken);
      await page.goto(`${localEnv.href}?service=${encodeURIComponent(service.origin.origin)}`, {
        waitUntil: "domcontentloaded",
      });

      const sidebar = page.getByRole("complementary", { name: "Sidebar" });
      await sidebar.getByRole("link", { name: "Spaces", exact: true }).click();
      const switcher = page.getByRole("button", { name: "Payments, switch Space" });
      await expect(switcher).toBeVisible();
      await expect(page.getByText("Only you", { exact: true })).toBeVisible();

      await switcher.click();
      const menu = page.getByRole("menu", { name: "Spaces" });
      await expect(menu.getByRole("menuitemradio", { name: "Payments, private" })).toHaveAttribute(
        "aria-checked",
        "true",
      );
      await menu.getByRole("menuitem", { name: "New Space…" }).click();

      const dialog = page.getByRole("dialog", { name: "New Space" });
      const name = dialog.getByRole("textbox", { name: "Space name" });
      const key = dialog.getByRole("textbox", { name: "Space key" });
      const create = dialog.getByRole("button", { name: "Create Space" });
      await expect(name).toBeFocused();
      await expect(create).toBeDisabled();
      // First unused color: Payments uses tone 1.
      await expect(dialog.getByRole("radio", { name: "Color 2, unused" })).toHaveAttribute(
        "aria-checked",
        "true",
      );

      await name.fill("Mobile app");
      await expect(key).toHaveValue("MA");
      await expect(dialog.getByText("Suggested from the name")).toBeVisible();
      if (reviewOut) {
        mkdirSync(reviewOut, { recursive: true });
        await page.screenshot({ path: join(reviewOut, "new-space-suggested.png") });
      }

      await key.fill("mobile");
      await expect(key).toHaveValue("MOBILE");
      await expect(dialog.getByRole("alert")).toHaveText("Use 2–5 letters, A–Z.");
      await expect(create).toBeDisabled();

      await key.fill("PAY");
      await expect(dialog.getByRole("alert")).toHaveText(
        "You already use PAY for another Space or as a former key.",
      );

      await key.fill("MOB");
      await dialog.getByRole("radio", { name: "Color 3, unused" }).click();
      await create.click();
      await expect(dialog).toBeHidden();

      const created = page.getByRole("button", { name: "Mobile app, switch Space" });
      await expect(created).toBeVisible();
      await expect(page).toHaveURL(/[?&]spaces=[0-9a-f-]{36}/);
      await created.click();
      await expect(menu.getByRole("menuitemradio")).toHaveText([
        /Payments\s*PAY/,
        /Mobile app\s*MOB/,
      ]);
      await expect(
        menu.getByRole("menuitemradio", { name: "Mobile app, private" }),
      ).toHaveAttribute("aria-checked", "true");
      if (reviewOut) await page.screenshot({ path: join(reviewOut, "space-switcher.png") });

      // The API agrees: the creator is the Owner of both Spaces.
      const listed = await service.fetch("/v1/spaces", {
        headers: { Authorization: `Bearer ${account.sessionToken}` },
      });
      const spaces: unknown = await listed.json();
      expect(spaces).toEqual([
        expect.objectContaining({ key: "PAY", role: "owner" }),
        expect.objectContaining({ key: "MOB", name: "Mobile app", color: "tile-3", role: "owner" }),
      ]);
    } finally {
      await localEnv?.dispose();
      await disposeService?.();
      await core.stop();
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("reports a key the server knows is taken", async ({ page }) => {
    const root = mkdtempSync("/tmp/sigo-spaces-taken-");
    const core = await startCore(join(root, "core"), "spaces-taken");
    let localEnv: LocalEnvironment | undefined;
    let disposeService: (() => Promise<void>) | undefined;
    try {
      localEnv = await startLocalEnvironment({ root, coreSocket: core.socketPath });
      const { service } = await startLocalService({ webOrigin: localEnv.origin });
      disposeService = () => service.dispose();
      const d1 = await service.d1();
      const account = await createTestAccount(d1, { name: "Zio" });
      // A former key the client cannot see: only the server knows it is reserved.
      await d1
        .prepare(
          "INSERT INTO space_key_aliases (space_id, owner_account_id, key, retired_at) VALUES ('gone', ?, 'OLD', ?)",
        )
        .bind(account.accountId, Date.now())
        .run();

      await localEnv.signIn(page);
      await signInAs(page, service, account.sessionToken);
      await page.goto(
        `${localEnv.href}?service=${encodeURIComponent(service.origin.origin)}&spaces=open`,
        { waitUntil: "domcontentloaded" },
      );
      await page.getByRole("button", { name: "New Space…" }).click();
      const dialog = page.getByRole("dialog", { name: "New Space" });
      await dialog.getByRole("textbox", { name: "Space name" }).fill("Old things");
      await dialog.getByRole("textbox", { name: "Space key" }).fill("OLD");
      await dialog.getByRole("button", { name: "Create Space" }).click();
      await expect(dialog.getByRole("alert")).toHaveText(
        "You already use OLD for another Space or as a former key.",
      );
      await expect(dialog.getByRole("button", { name: "Create Space" })).toBeDisabled();
    } finally {
      await localEnv?.dispose();
      await disposeService?.();
      await core.stop();
      rmSync(root, { recursive: true, force: true });
    }
  });
});
