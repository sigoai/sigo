// Workspaces settings scenarios extracted from workspaces.spec.ts.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, type Browser, type Page } from "@playwright/test";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import { certifyGrantChange } from "../../apps/server/test/grant-fixtures.ts";
import { addWorkspaceMember } from "../../apps/server/test/workspaces.ts";
import { signInAs, startLocalService } from "./account-fixture.ts";
import { startCore } from "./core-fixture.ts";
import { startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";
import type { WorkspacesGeneralDeps } from "./workspaces-fixture.ts";

const reviewOut = process.env["SIGO_DESIGN_REVIEW_OUT"];

export async function ownerChangesNameScenario(
  { page }: { page: Page },
  deps: WorkspacesGeneralDeps,
) {
  await deps.withWorkbench(
    "workspace-general",
    async ({ service, open }) => {
      const owner = await createTestAccount(await service.d1(), { name: "Zio" });
      const created = await deps.api(service, owner.sessionToken, "/v1/workspaces", {
        method: "POST",
        body: { name: "Payments", key: "PAY", address: "payments", color: "tile-1" },
      });
      const workspace = (await created.json()) as { id: string };
      await deps.api(service, owner.sessionToken, "/v1/workspaces", {
        method: "POST",
        body: { name: "Platform", key: "PLT", address: "platform", color: "tile-2" },
      });
      const current = async () =>
        (await (
          await deps.api(service, owner.sessionToken, `/v1/workspaces/${workspace.id}`)
        ).json()) as {
          name: string;
          key: string;
          color: string;
          version: number;
        };

      await open(owner.sessionToken);
      await page.getByRole("button", { name: "Payments, switch Workspace" }).click();
      await page.getByRole("menuitem", { name: "Workspace settings" }).click();
      await expect(page).toHaveURL(/[?&]workspaceSettings=general/);
      await expect(
        page.getByRole("dialog", { name: "Workspace settings: Payments" }),
      ).toBeVisible();
      // The dialog's name follows the Workspace name, which this test changes.
      const dialog = page.getByRole("dialog", { name: /^Workspace settings: / });
      await expect(dialog.getByRole("navigation", { name: "Workspace settings" })).toBeVisible();
      await expect(dialog.getByText("General", { exact: true }).first()).toHaveAttribute(
        "aria-current",
        "page",
      );
      await expect(dialog.getByText("Only you", { exact: true })).toBeVisible();
      await expect(dialog.getByRole("button", { name: "Transfer ownership…" })).toBeEnabled();
      await expect(dialog.getByText("To leave, make someone else the Owner first.")).toBeVisible();
      await expect(dialog.getByText(/isn’t available yet/i)).toHaveCount(0);
      await expect(dialog.getByRole("button", { name: "Delete Workspace…" })).toBeVisible();
      if (reviewOut) {
        mkdirSync(reviewOut, { recursive: true });
        await page.screenshot({ path: join(reviewOut, "workspace-general-owner.png") });
      }

      const name = dialog.getByRole("textbox", { name: "Workspace name" });
      await name.fill("Billing");
      await name.press("Enter");
      await expect(page.getByRole("dialog", { name: "Workspace settings: Billing" })).toBeVisible();
      await expect.poll(async () => (await current()).name).toBe("Billing");

      const key = dialog.getByRole("textbox", { name: "Workspace key" });
      await key.fill("plt");
      await expect(key).toHaveValue("PLT");
      await expect(dialog.getByRole("alert")).toHaveText(
        "You already use PLT for another Workspace or as a former key.",
      );
      if (reviewOut)
        await page.screenshot({ path: join(reviewOut, "workspace-general-key-taken.png") });
      await key.press("Enter");
      await key.fill("PMT");
      await key.blur();
      await expect.poll(async () => (await current()).key).toBe("PMT");

      await dialog.getByRole("radio", { name: "Color 3" }).click();
      await expect(dialog.getByRole("radio", { name: "Color 3" })).toHaveAttribute(
        "aria-checked",
        "true",
      );
      await expect.poll(async () => (await current()).color).toBe("tile-3");

      // Another device renames the Workspace; the next save from this page must not overwrite it.
      const latest = await current();
      const elsewhere = await deps.api(
        service,
        owner.sessionToken,
        `/v1/workspaces/${workspace.id}`,
        {
          method: "PUT",
          body: {
            name: "Changed elsewhere",
            key: "PMT",
            address: "changed-elsewhere",
            color: "tile-3",
            version: latest.version,
          },
        },
      );
      expect(elsewhere.status).toBe(200);
      await dialog.getByRole("radio", { name: "Color 4" }).click();
      await expect(dialog.getByRole("alert")).toHaveText(
        "This Workspace was changed somewhere else. Showing the latest values.",
      );
      await expect(name).toHaveValue("Changed elsewhere");
      await expect(dialog.getByRole("radio", { name: "Color 3" })).toHaveAttribute(
        "aria-checked",
        "true",
      );
      expect(await current()).toMatchObject({ name: "Changed elsewhere", color: "tile-3" });

      await page.getByRole("button", { name: "Close Workspace settings" }).click();
      await expect(page).not.toHaveURL(/workspaceSettings=/);
      await expect(
        page.getByRole("button", { name: "Changed elsewhere, switch Workspace" }),
      ).toBeVisible();
    },
    page,
  );
}

export async function ownerChangesRolesScenario(
  { page, browser }: { page: Page; browser: Browser },
  deps: WorkspacesGeneralDeps,
) {
  const root = mkdtempSync("/tmp/sigo-workspace-member-lifecycle-");
  const core = await startCore(join(root, "core"), "workspace-member-lifecycle");
  let localEnv: LocalEnvironment | undefined;
  let disposeService: (() => Promise<void>) | undefined;
  let memberContext: import("@playwright/test").BrowserContext | undefined;
  try {
    localEnv = await startLocalEnvironment({ root, coreSocket: core.socketPath });
    const { service } = await startLocalService({ webOrigin: localEnv.origin });
    disposeService = () => service.dispose();
    const d1 = await service.d1();
    const owner = await createTestAccount(d1, { name: "Leen", email: "leen@example.com" });
    const mei = await createTestAccount(d1, { name: "Mei", email: "mei@example.com" });
    const sam = await createTestAccount(d1, { name: "Sam", email: "sam@studio.dev" });
    const created = await deps.api(service, owner.sessionToken, "/v1/workspaces", {
      method: "POST",
      body: { name: "Payments", key: "PAY", address: "payments", color: "tile-1" },
    });
    const workspace = (await created.json()) as { id: string };
    await addWorkspaceMember(d1, workspace.id, mei, {
      invitedBy: owner,
      joinedAt: Date.now() - 10_000,
    });
    await addWorkspaceMember(d1, workspace.id, sam, {
      role: "guest",
      via: "link",
      joinedAt: Date.now() - 5_000,
    });

    const workspacesUrl = `${localEnv.href}?service=${encodeURIComponent(service.origin.origin)}&workspaces=open`;

    // Mei opens Payments in a second browser context and keeps it open while Leen manages members.
    memberContext = await browser.newContext();
    const memberPage = await memberContext.newPage();
    await localEnv.signIn(memberPage);
    await signInAs(memberPage, service, mei.sessionToken);
    await memberPage.goto(workspacesUrl, { waitUntil: "domcontentloaded" });
    await expect(memberPage.getByRole("heading", { name: "What needs to be done?" })).toBeVisible();

    // Leen opens Workspace settings > Members.
    await localEnv.signIn(page);
    await signInAs(page, service, owner.sessionToken);
    await page.goto(workspacesUrl, { waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: "Payments, switch Workspace" }).click();
    await page.getByRole("menuitem", { name: "Workspace settings" }).click();
    const dialog = page.getByRole("dialog", { name: "Workspace settings: Payments" });
    await dialog.getByRole("button", { name: "Manage members" }).click();

    // Member -> Guest asks for confirmation in a popover.
    await dialog.getByRole("button", { name: "Role for Mei: Member" }).click();
    await page.getByRole("menuitemradio", { name: "Guest" }).click();
    const demoteConfirm = page.getByRole("alertdialog", { name: "Make Mei a Guest?" });
    await expect(demoteConfirm).toBeVisible();
    await expect(demoteConfirm).toContainText("Mei will no longer edit.");
    if (reviewOut) {
      mkdirSync(reviewOut, { recursive: true });
      await page.screenshot({
        path: join(reviewOut, "workspace-members-role-change.png"),
        animations: "disabled",
      });
    }
    await demoteConfirm.getByRole("button", { name: "Make Guest" }).click();
    await expect(demoteConfirm).toBeHidden();
    await expect(dialog.getByRole("button", { name: "Role for Mei: Guest" })).toBeVisible();

    // Guest -> Member applies directly.
    await dialog.getByRole("button", { name: "Role for Sam: Guest" }).click();
    await page.getByRole("menuitemradio", { name: "Member" }).click();
    await expect(dialog.getByRole("button", { name: "Role for Sam: Member" })).toBeVisible();

    // Owner removes Mei via row menu -> Remove confirmation dialog.
    await dialog.getByRole("button", { name: "Actions for Mei" }).click();
    await page.getByRole("menuitem", { name: "Remove from Workspace…" }).click();
    const removeConfirm = page.getByRole("alertdialog", { name: "Remove Mei from Payments?" });
    await expect(removeConfirm).toBeVisible();
    await expect(removeConfirm).toContainText("Mei loses access right away.");
    await expect(removeConfirm).toContainText("Past comments stay, marked Former member.");
    if (reviewOut) {
      await page.screenshot({
        path: join(reviewOut, "workspace-members-remove.png"),
        animations: "disabled",
      });
    }
    await removeConfirm.getByRole("button", { name: "Remove" }).click();
    await expect(removeConfirm).toBeHidden();
    await expect(dialog.getByRole("list", { name: "Members" }).getByRole("listitem")).toHaveCount(
      2,
    );

    // Owner expands Membership history and sees the recorded events newest first.
    const historyToggle = dialog.getByRole("button", { name: /Membership history/ });
    await expect(historyToggle).toHaveAttribute("aria-expanded", "false");
    await historyToggle.click();
    await expect(historyToggle).toHaveAttribute("aria-expanded", "true");
    const historySection = dialog.getByRole("region", { name: "Membership history" });
    await expect(historySection).toContainText("Mei was removed by Leen");
    await expect(historySection).toContainText("Leen changed Sam’s role to Member");
    await expect(historySection).toContainText("Leen changed Mei’s role to Guest");
    await expect(historySection).toContainText("Leen created the Workspace");
    if (reviewOut) {
      await page.screenshot({
        path: join(reviewOut, "workspace-members-history.png"),
        animations: "disabled",
      });
    }

    // Mei's next request receives NOT_FOUND (triggered by window focus) and switches to DeskWorkspaceNoAccess removed state.
    await memberPage.bringToFront();
    await memberPage.evaluate(() => window.dispatchEvent(new Event("focus")));
    const noAccess = memberPage.getByRole("main", { name: "No access to Payments" });
    await expect(noAccess).toBeVisible();
    await expect(
      noAccess.getByRole("heading", { name: "You no longer have access to Payments", level: 1 }),
    ).toBeVisible();
    await expect(
      memberPage.getByRole("button", { name: "Payments, switch Workspace" }),
    ).toHaveCount(0);
    if (reviewOut) {
      await memberPage.screenshot({
        path: join(reviewOut, "workspace-no-access-removed.png"),
        animations: "disabled",
      });
    }
    await noAccess.getByRole("button", { name: "Go to Workspaces" }).click();
    await expect(memberPage).toHaveURL(/[?&]workspaces=open/);

    // Sam leaves Payments from Workspace settings > General.
    await localEnv.signIn(memberPage);
    await signInAs(memberPage, service, sam.sessionToken);
    await memberPage.goto(workspacesUrl, { waitUntil: "domcontentloaded" });
    await memberPage.getByRole("button", { name: "Payments, switch Workspace" }).click();
    await memberPage.getByRole("menuitem", { name: "Workspace settings" }).click();
    const samDialog = memberPage.getByRole("dialog", { name: "Workspace settings: Payments" });
    const leaveBtn = samDialog.getByRole("button", { name: "Leave Workspace…" });
    await expect(leaveBtn).toBeEnabled();
    await leaveBtn.click();
    const leaveConfirm = memberPage.getByRole("alertdialog", { name: "Leave Payments?" });
    await expect(leaveConfirm).toBeVisible();
    await expect(leaveConfirm).toContainText("You lose access to Payments right away.");
    await leaveConfirm.getByRole("button", { name: "Leave Workspace" }).click();
    await expect(leaveConfirm).toBeHidden();
    await expect(
      memberPage.getByRole("heading", { name: "One place for your team’s work" }),
    ).toBeVisible();
    const samAfter = await deps.api(service, sam.sessionToken, `/v1/workspaces/${workspace.id}`);
    expect(samAfter.status).toBe(404);
  } finally {
    await memberContext?.close();
    await localEnv?.dispose();
    await disposeService?.();
    await core.stop();
    rmSync(root, { recursive: true, force: true });
  }
}

export async function ownerInvitesByEmailScenario(
  { page, browser }: { page: Page; browser: Browser },
  deps: WorkspacesGeneralDeps,
) {
  const root = mkdtempSync("/tmp/sigo-workspace-invitations-");
  const core = await startCore(join(root, "core"), "workspace-invitations");
  let localEnv: LocalEnvironment | undefined;
  let disposeService: (() => Promise<void>) | undefined;
  let inviteeContext: import("@playwright/test").BrowserContext | undefined;
  try {
    localEnv = await startLocalEnvironment({ root, coreSocket: core.socketPath });
    const { service } = await startLocalService({
      webOrigin: localEnv.origin,
      email: "recording",
    });
    disposeService = () => service.dispose();
    const d1 = await service.d1();
    const owner = await createTestAccount(d1, { name: "Leen", email: "leen@example.com" });
    const mei = await createTestAccount(d1, { name: "Mei", email: "mei@example.com" });
    const other = await createTestAccount(d1, { name: "Alex", email: "alex@gmail.com" });
    const created = await deps.api(service, owner.sessionToken, "/v1/workspaces", {
      method: "POST",
      body: { name: "Payments", key: "PAY", address: "payments", color: "tile-1" },
    });
    expect(created.ok).toBe(true);
    const { id: workspaceId } = (await created.json()) as { id: string };
    const workspacesUrl = `${localEnv.href}?service=${encodeURIComponent(service.origin.origin)}&workspaces=open`;

    // Owner opens Workspace settings > Members and invites Mei plus a second address to exercise Pending tab.
    await localEnv.signIn(page);
    await signInAs(page, service, owner.sessionToken);
    await page.goto(workspacesUrl, { waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: "Payments, switch Workspace" }).click();
    await page.getByRole("menuitem", { name: "Workspace settings" }).click();
    const settingsDialog = page.getByRole("dialog", { name: "Workspace settings: Payments" });
    await settingsDialog.getByRole("button", { name: "Manage members" }).click();

    await settingsDialog.getByRole("button", { name: "Invite people" }).click();
    const inviteDialog = page.getByRole("dialog", { name: "Invite to Payments" });
    await expect(inviteDialog).toBeVisible();
    await expect(
      inviteDialog.getByText(
        "People you invite can see every Task, Document, Design, and published evidence here, including what already exists.",
      ),
    ).toBeVisible();

    const emailInput = inviteDialog.getByRole("textbox", { name: "Add emails" });
    await emailInput.fill("mei@example.com");
    await emailInput.press("Enter");
    await emailInput.fill("tomas@example.com");
    await emailInput.press("Enter");
    if (reviewOut) {
      mkdirSync(reviewOut, { recursive: true });
      await page.screenshot({
        path: join(reviewOut, "workspace-members-invite-dialog.png"),
        animations: "disabled",
      });
    }
    await inviteDialog.getByRole("button", { name: "Invite", exact: true }).click();
    await expect(inviteDialog).toBeHidden();
    await expect(page.getByText("Invited 2 people")).toBeVisible();

    // Backdate tomas's expiry to 18 hours from now to verify the <24h attention highlight in Pending.
    await certifyGrantChange(d1, workspaceId, () =>
      d1
        .prepare("UPDATE workspace_invitations SET expires_at = ? WHERE email = ?")
        .bind(Date.now() + 18 * 60 * 60 * 1000, "tomas@example.com")
        .run(),
    );
    await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));

    await settingsDialog.getByRole("radio", { name: "Pending, 2" }).click();
    const pendingList = settingsDialog.getByRole("list", { name: "Pending invitations" });
    await expect(pendingList.getByRole("listitem")).toHaveCount(2);
    await expect(pendingList).toContainText("mei@example.com");
    await expect(pendingList).toContainText("tomas@example.com");
    await expect(pendingList).toContainText(/Expires in 1[78] hours/);
    if (reviewOut) {
      mkdirSync(reviewOut, { recursive: true });
      await page.screenshot({
        path: join(reviewOut, "workspace-members-pending.png"),
        animations: "disabled",
      });
    }

    // Revoke tomas and click Undo to restore.
    const tomasRow = pendingList.getByRole("listitem", { name: /^tomas@example\.com/ });
    await tomasRow.getByRole("button", { name: "Revoke" }).click();
    await expect(pendingList.getByRole("listitem")).toHaveCount(1);
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(pendingList.getByRole("listitem")).toHaveCount(2);

    // Extract the secret /join/<token> link emailed to Mei.
    const sent = await service.sentEmails();
    const meiEmail = sent.find((item) => item.to === "mei@example.com");
    expect(meiEmail).toBeDefined();
    const joinLink = meiEmail?.links[0] ?? "";
    expect(joinLink).toContain("/join/");

    // Invitee opens the emailed link while signed out first (signedOut state).
    inviteeContext = await browser.newContext(
      reviewOut ? { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 } : undefined,
    );
    const inviteePage = await inviteeContext.newPage();
    await inviteePage.goto(joinLink, { waitUntil: "domcontentloaded" });
    await expect(
      inviteePage.getByRole("heading", {
        name: "Leen invited you to join Payments as a Member",
        level: 1,
      }),
    ).toBeVisible();
    await expect(inviteePage.getByRole("heading", { name: "Sign in to join" })).toBeVisible();
    await expect(inviteePage.getByText("Invitation for mei@example.com")).toBeVisible();
    if (reviewOut) {
      await inviteePage.screenshot({
        path: join(reviewOut, "web-workspace-join-signedOut.png"),
        animations: "disabled",
      });
    }

    // Signed in as a different account (otherAccount state).
    await signInAs(inviteePage, service, other.sessionToken);
    await inviteePage.reload({ waitUntil: "domcontentloaded" });
    await expect(
      inviteePage.getByText(
        "This invitation was sent to mei@example.com. You're signed in as alex@gmail.com.",
      ),
    ).toBeVisible();
    await expect(inviteePage.getByRole("button", { name: "Join as alex@gmail.com" })).toBeVisible();
    if (reviewOut) {
      await inviteePage.screenshot({
        path: join(reviewOut, "web-workspace-join-otherAccount.png"),
        animations: "disabled",
      });
    }

    // Signed in as Mei (ready state) -> Join -> opens Payments and shows both Leen and Mei in Members.
    await localEnv.signIn(inviteePage);
    await signInAs(inviteePage, service, mei.sessionToken);
    await inviteePage.goto(joinLink, { waitUntil: "domcontentloaded" });
    await expect(
      inviteePage.getByRole("button", { name: "Join Payments", exact: true }),
    ).toBeVisible();
    if (reviewOut) {
      await inviteePage.screenshot({
        path: join(reviewOut, "web-workspace-join-ready.png"),
        animations: "disabled",
      });
    }

    await inviteePage.getByRole("button", { name: "Join Payments", exact: true }).click();
    await expect(
      inviteePage.getByRole("heading", { name: "You joined Payments", level: 1 }),
    ).toBeVisible();
    if (reviewOut) {
      await inviteePage.screenshot({
        path: join(reviewOut, "web-workspace-join-joined.png"),
        animations: "disabled",
      });
    }
    await expect(inviteePage.getByRole("heading", { name: "What needs to be done?" })).toBeVisible({
      timeout: 10_000,
    });

    // Mei opens Workspace settings > Members and sees both Leen and Mei.
    await inviteePage.getByRole("button", { name: "Payments, switch Workspace" }).click();
    await inviteePage.getByRole("menuitem", { name: "Workspace settings" }).click();
    const meiDialog = inviteePage.getByRole("dialog", { name: "Workspace settings: Payments" });
    await meiDialog.getByRole("link", { name: "Members" }).click();
    const meiMembers = meiDialog.getByRole("list", { name: "Members" });
    await expect(meiMembers.getByRole("listitem")).toHaveCount(2);
    await expect(meiMembers.getByRole("listitem", { name: /^Leen, Owner/ })).toBeVisible();
    await expect(
      meiMembers.getByRole("listitem", { name: /^Mei, Member, joined .* via invitation$/ }),
    ).toContainText("You");

    // Owner switches back to All and sees Mei as a Member joined via invitation (Pending drops to 1).
    await page.bringToFront();
    await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
    await settingsDialog.getByRole("radio", { name: /^All,/ }).click();
    const ownerMembers = settingsDialog.getByRole("list", { name: "Members" });
    await expect(ownerMembers.getByRole("listitem")).toHaveCount(2);
    await expect(
      ownerMembers.getByRole("listitem", { name: /^Mei, Member, joined .* via invitation$/ }),
    ).toContainText("mei@example.com");
    await expect(settingsDialog.getByRole("radio", { name: "Pending, 1" })).toBeVisible();

    // Revisiting the join link as Mei shows alreadyMember.
    await inviteePage.goto(joinLink, { waitUntil: "domcontentloaded" });
    await expect(
      inviteePage.getByRole("heading", { name: "You're already in Payments", level: 1 }),
    ).toBeVisible();
    await expect(inviteePage.getByRole("button", { name: "Open Payments" })).toBeVisible();
    if (reviewOut) {
      await inviteePage.screenshot({
        path: join(reviewOut, "web-workspace-join-alreadyMember.png"),
        animations: "disabled",
      });
    }

    // Unknown/revoked token shows revoked state without naming any Workspace.
    await inviteePage.goto(
      `${localEnv.origin}/join/unknown-revoked-token?service=${encodeURIComponent(service.origin.origin)}`,
      { waitUntil: "domcontentloaded" },
    );
    await expect(
      inviteePage.getByRole("heading", { name: "This invitation is no longer valid", level: 1 }),
    ).toBeVisible();
    if (reviewOut) {
      await inviteePage.screenshot({
        path: join(reviewOut, "web-workspace-join-revoked.png"),
        animations: "disabled",
      });
    }

    // Expired invitation shows expired state with inviter name and no Workspace name.
    const tomasEmails = (await service.sentEmails()).filter(
      (item) => item.to === "tomas@example.com",
    );
    const tomasLink = tomasEmails[tomasEmails.length - 1]?.links[0] ?? "";
    await certifyGrantChange(d1, workspaceId, () =>
      d1
        .prepare(
          "UPDATE workspace_invitations SET expires_at = ? WHERE email = ? AND status = 'pending'",
        )
        .bind(Date.now() - 1_000, "tomas@example.com")
        .run(),
    );
    await inviteePage.goto(tomasLink, { waitUntil: "domcontentloaded" });
    await expect(
      inviteePage.getByRole("heading", { name: "This invitation expired", level: 1 }),
    ).toBeVisible();
    await expect(inviteePage.getByText("Ask Leen for a new one.")).toBeVisible();
    if (reviewOut) {
      await inviteePage.screenshot({
        path: join(reviewOut, "web-workspace-join-expired.png"),
        animations: "disabled",
      });
    }
  } finally {
    await inviteeContext?.close();
    await localEnv?.dispose();
    await disposeService?.();
    await core.stop();
    rmSync(root, { recursive: true, force: true });
  }
}
