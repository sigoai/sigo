// Workspaces Invite link scenario extracted from workspaces.spec.ts.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, type Browser, type Page } from "@playwright/test";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import { signInAs, startLocalService } from "./account-fixture.ts";
import { startCore } from "./core-fixture.ts";
import { startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";
import type { WorkspacesApiDeps } from "./workspaces-fixture.ts";

const reviewOut = process.env["SIGO_DESIGN_REVIEW_OUT"];

export async function inviteLinkScenario(
  { page, browser }: { page: Page; browser: Browser },
  deps: WorkspacesApiDeps,
) {
  const root = mkdtempSync("/tmp/sigo-workspace-invite-link-");
  const core = await startCore(join(root, "core"), "workspace-invite-link");
  let localEnv: LocalEnvironment | undefined;
  let disposeService: (() => Promise<void>) | undefined;
  let joinerContext: import("@playwright/test").BrowserContext | undefined;
  try {
    localEnv = await startLocalEnvironment({ root, coreSocket: core.socketPath });
    const { service } = await startLocalService({ webOrigin: localEnv.origin });
    disposeService = () => service.dispose();
    const d1 = await service.d1();
    const owner = await createTestAccount(d1, { name: "Leen", email: "leen@example.com" });
    const ana = await createTestAccount(d1, { name: "Ana", email: "ana@example.com" });
    const created = await deps.api(service, owner.sessionToken, "/v1/workspaces", {
      method: "POST",
      body: { name: "Payments", key: "PAY", address: "payments", color: "tile-1" },
    });
    expect(created.ok).toBe(true);
    const workspacesUrl = `${localEnv.href}?service=${encodeURIComponent(service.origin.origin)}&workspaces=open`;

    // Grant clipboard permissions on the Owner page so Copy link writes directly to navigator.clipboard.
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"], {
      origin: localEnv.origin,
    });

    await localEnv.signIn(page);
    await signInAs(page, service, owner.sessionToken);
    await page.goto(workspacesUrl, { waitUntil: "domcontentloaded" });

    // Owner opens Share popover, turns on Invite link, and copies the link.
    await page.getByRole("button", { name: "Invite", exact: true }).click();
    const shareCard = page.getByRole("region", { name: "Invite to Payments" });
    await expect(shareCard).toBeVisible();
    const linkSwitch = shareCard.getByRole("switch", { name: "Invite link" });
    await expect(linkSwitch).toHaveAttribute("aria-checked", "false");
    await linkSwitch.click();
    await expect(linkSwitch).toHaveAttribute("aria-checked", "true");
    await expect(shareCard.getByText("Anyone with the link joins as")).toBeVisible();

    if (reviewOut) {
      mkdirSync(reviewOut, { recursive: true });
      await page.screenshot({
        path: join(reviewOut, "desk-workspace-share-linkOn.png"),
        animations: "disabled",
      });
    }

    const copyBtn = shareCard.getByRole("button", { name: "Copy link" });
    await copyBtn.click();
    await expect(shareCard.getByRole("button", { name: "Copied" })).toBeVisible();
    const copiedUrl = await page.evaluate(() => navigator.clipboard.readText());
    expect(copiedUrl).toContain("/join/lnk_");

    // Another account opens the copied link while signed out -> sees link heading without Invitation for line.
    joinerContext = await browser.newContext(
      reviewOut ? { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 } : undefined,
    );
    const joinerPage = await joinerContext.newPage();
    await joinerPage.goto(copiedUrl, { waitUntil: "domcontentloaded" });
    await expect(
      joinerPage.getByRole("heading", { name: "You're invited to join Payments", level: 1 }),
    ).toBeVisible();
    await expect(joinerPage.getByRole("heading", { name: "Sign in to join" })).toBeVisible();
    await expect(joinerPage.getByText(/Invitation for /)).toHaveCount(0);
    if (reviewOut) {
      await joinerPage.screenshot({
        path: join(reviewOut, "web-workspace-join-link-signedOut.png"),
        animations: "disabled",
      });
    }

    // Ana signs in, previews ready state, clicks Join Payments, and enters Payments.
    await localEnv.signIn(joinerPage);
    await signInAs(joinerPage, service, ana.sessionToken);
    await joinerPage.goto(copiedUrl, { waitUntil: "domcontentloaded" });
    await expect(
      joinerPage.getByRole("heading", { name: "You're invited to join Payments", level: 1 }),
    ).toBeVisible();
    await expect(
      joinerPage.getByRole("button", { name: "Join Payments", exact: true }),
    ).toBeVisible();
    if (reviewOut) {
      await joinerPage.screenshot({
        path: join(reviewOut, "web-workspace-join-link-ready.png"),
        animations: "disabled",
      });
    }

    await joinerPage.getByRole("button", { name: "Join Payments", exact: true }).click();
    await expect(
      joinerPage.getByRole("heading", { name: "You joined Payments", level: 1 }),
    ).toBeVisible();
    await expect(
      joinerPage.getByRole("button", { name: "Payments, switch Workspace" }),
    ).toBeVisible();

    // Re-opening the same link after joining shows alreadyMember.
    await joinerPage.goto(copiedUrl, { waitUntil: "domcontentloaded" });
    await expect(
      joinerPage.getByRole("heading", { name: "You're already in Payments", level: 1 }),
    ).toBeVisible();

    // Owner brings window back to focus, opens Workspace settings > Members: sees Ana joined via invite link,
    // changes expiry, and resets the link.
    await page.bringToFront();
    await page.evaluate(() => {
      window.dispatchEvent(new Event("visibilitychange"));
      window.dispatchEvent(new Event("focus"));
    });
    await shareCard.getByRole("button", { name: "Manage members" }).click();
    const settingsDialog = page.getByRole("dialog", { name: "Workspace settings: Payments" });
    await expect(settingsDialog).toBeVisible();
    const membersList = settingsDialog.getByRole("list", { name: "Members" });
    await expect(
      membersList.getByRole("listitem", { name: /^Ana, Member, joined .* via invite link$/ }),
    ).toBeVisible();
    if (reviewOut) {
      await page.screenshot({
        path: join(reviewOut, "desk-board-members-invite-link.png"),
        animations: "disabled",
      });
    }

    const invitationsSection = settingsDialog.getByRole("region", { name: "Invitations" });
    await expect(invitationsSection.getByRole("switch", { name: "Invite link" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    await invitationsSection.getByRole("button", { name: "Invite link options" }).click();
    await page.getByRole("menuitemradio", { name: "7 days" }).click();
    await expect(invitationsSection).toContainText(/Expires in 7 days/);

    await invitationsSection.getByRole("button", { name: "Invite link options" }).click();
    await page.getByRole("menuitem", { name: "Reset link…" }).click();
    const resetDialog = page.getByRole("alertdialog", { name: "Reset invite link?" });
    await expect(resetDialog).toContainText("The current link stops working right away.");
    await resetDialog.getByRole("button", { name: "Reset link", exact: true }).click();
    await expect(resetDialog).toBeHidden();

    // Old copied link now renders the invalid (`linkOff`) state with Request access wired to SIGO-589.
    await joinerPage.goto(copiedUrl, { waitUntil: "domcontentloaded" });
    await expect(
      joinerPage.getByRole("heading", { name: "This invite link no longer works", level: 1 }),
    ).toBeVisible();
    await expect(joinerPage.getByRole("button", { name: "Request access" })).toBeVisible();
    if (reviewOut) {
      await joinerPage.screenshot({
        path: join(reviewOut, "web-workspace-join-linkOff.png"),
        animations: "disabled",
      });
    }

    // Copy the newly rotated link, then turn off Invite link so a third user sees `linkOff` and can Request access.
    await invitationsSection.getByRole("button", { name: "Copy link" }).click();
    await expect(invitationsSection.getByRole("button", { name: "Copied" })).toBeVisible();
    const disabledLinkUrl = await page.evaluate(() => navigator.clipboard.readText());
    await invitationsSection.getByRole("switch", { name: "Invite link" }).click();
    await expect(invitationsSection.getByRole("switch", { name: "Invite link" })).toHaveAttribute(
      "aria-checked",
      "false",
    );

    const ken = await createTestAccount(d1, { name: "Ken", email: "ken@example.com" });
    await signInAs(joinerPage, service, ken.sessionToken);
    await joinerPage.goto(disabledLinkUrl, { waitUntil: "domcontentloaded" });
    await expect(
      joinerPage.getByRole("heading", { name: "This invite link no longer works", level: 1 }),
    ).toBeVisible();
    await joinerPage.getByRole("button", { name: "Request access" }).click();
    await expect(joinerPage.getByText(/Request sent/)).toBeVisible();
    await expect(joinerPage.getByRole("button", { name: "Withdraw request" })).toBeVisible();
  } finally {
    await joinerContext?.close();
    await localEnv?.dispose();
    await disposeService?.();
    await core.stop();
    rmSync(root, { recursive: true, force: true });
  }
}
