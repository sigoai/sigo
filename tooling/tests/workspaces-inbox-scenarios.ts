// Workspaces Inbox and notification scenarios extracted from workspaces.spec.ts.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, type Browser, type Page } from "@playwright/test";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import { addWorkspaceMember } from "../../apps/server/test/workspaces.ts";
import { signInAs, startLocalService } from "./account-fixture.ts";
import { startCore } from "./core-fixture.ts";
import { startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";
import type { WorkspacesApiDeps } from "./workspaces-fixture.ts";

const reviewOut = process.env["SIGO_DESIGN_REVIEW_OUT"];

/** The Tasks button opens the account's outstanding requests and outcomes, even without a Workspace. */
async function openUpdates(page: Page) {
  await page
    .getByRole("complementary", { name: "Sidebar" })
    .getByRole("link", { name: /^Tasks/ })
    .click();
  return page.getByRole("region", { name: "Workspace updates" });
}

export async function inviteeJoinsFromInboxScenario(
  { page, browser }: { page: Page; browser: Browser },
  deps: WorkspacesApiDeps,
) {
  const root = mkdtempSync("/tmp/sigo-workspace-inbox-");
  const core = await startCore(join(root, "core"), "workspace-inbox");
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
    const alex = await createTestAccount(d1, { name: "Alex", email: "alex@example.com" });

    const created = await deps.api(service, owner.sessionToken, "/v1/workspaces", {
      method: "POST",
      body: { name: "Payments", key: "PAY", address: "payments", color: "tile-1" },
    });
    expect(created.ok).toBe(true);
    const { id: workspaceId } = (await created.json()) as { id: string };

    // Owner invites Mei (will Join from Updates) and Alex (will Decline from Updates).
    const invited = await deps.api(
      service,
      owner.sessionToken,
      `/v1/workspaces/${workspaceId}/invitations`,
      {
        method: "POST",
        body: { emails: ["mei@example.com", "alex@example.com"], role: "member" },
      },
    );
    expect(invited.ok).toBe(true);

    const workbenchUrl = `${localEnv.href}?service=${encodeURIComponent(service.origin.origin)}`;

    // Invitee (Mei) opens the workbench and sees the invitation in Updates.
    inviteeContext = await browser.newContext(
      reviewOut ? { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 } : undefined,
    );
    const inviteePage = await inviteeContext.newPage();
    await localEnv.signIn(inviteePage);
    await signInAs(inviteePage, service, mei.sessionToken);
    await inviteePage.goto(workbenchUrl, { waitUntil: "domcontentloaded" });

    const tasks = inviteePage.getByRole("link", { name: "Tasks, someone waits for you" });
    await expect(tasks).toBeVisible();
    const inviteeUpdates = await openUpdates(inviteePage);
    const inviteRow = inviteeUpdates.getByRole("article", {
      name: "Leen invited you to Payments",
    });
    await expect(inviteRow).toBeVisible();
    await expect(inviteRow.getByRole("button", { name: "Join", exact: true })).toBeVisible();
    await expect(inviteRow.getByRole("button", { name: "Decline", exact: true })).toBeVisible();
    if (reviewOut) {
      mkdirSync(reviewOut, { recursive: true });
      await inviteePage.screenshot({
        path: join(reviewOut, "desk-inbox-needsYou.png"),
        animations: "disabled",
      });
    }

    // Mei clicks Join -> enters Payments Workspace with welcome toast and appears in Members list.
    await inviteRow.getByRole("button", { name: "Join", exact: true }).click();
    await expect(inviteePage.getByText("Welcome to Payments")).toBeVisible();
    await expect(inviteRow).toBeHidden();
    await expect(tasks).toBeHidden();
    await expect(
      inviteePage.getByRole("button", { name: "Payments, switch Workspace" }),
    ).toBeVisible();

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

    // Owner opens workbench and sees `Mei joined Payments` in Updates; clicking it clears it.
    await localEnv.signIn(page);
    await signInAs(page, service, owner.sessionToken);
    await page.goto(workbenchUrl, { waitUntil: "domcontentloaded" });
    const ownerUpdates = await openUpdates(page);
    const joinedRow = ownerUpdates.getByRole("article", { name: "Mei joined Payments" });
    await expect(joinedRow).toBeVisible();
    if (reviewOut) {
      mkdirSync(reviewOut, { recursive: true });
      await page.screenshot({
        path: join(reviewOut, "desk-inbox-done.png"),
        animations: "disabled",
      });
    }
    await joinedRow.getByRole("button", { name: /Mei joined Payments/ }).click();
    await expect(joinedRow).toBeHidden();
    await expect(page.getByRole("button", { name: "Payments, switch Workspace" })).toBeVisible();

    // Owner removes Mei -> Mei refocuses window and sees `You were removed from Payments` in Updates.
    await meiDialog.getByRole("button", { name: "Close Workspace settings" }).click();
    await expect(meiDialog).toBeHidden();
    const removed = await deps.api(
      service,
      owner.sessionToken,
      `/v1/workspaces/${workspaceId}/members/${mei.accountId}`,
      { method: "DELETE", body: {} },
    );
    expect(removed.ok).toBe(true);

    await inviteePage.bringToFront();
    await inviteePage.evaluate(() => window.dispatchEvent(new Event("focus")));
    await inviteePage.getByRole("button", { name: "Go to Workspaces" }).click();
    const removedRow = inviteeUpdates.getByRole("article", {
      name: "You were removed from Payments",
    });
    await expect(removedRow).toBeVisible();
    await removedRow.getByRole("button", { name: /You were removed from Payments/ }).click();
    await expect(removedRow).toBeHidden();

    // Reload confirms the read state persisted on the Service.
    await inviteePage.reload({ waitUntil: "domcontentloaded" });
    await expect(
      inviteeUpdates.getByRole("article", { name: "You were removed from Payments" }),
    ).toHaveCount(0);

    // Alex declines silently from Updates -> disappears and writes no notification for Leen.
    await signInAs(inviteePage, service, alex.sessionToken);
    await inviteePage.goto(workbenchUrl, { waitUntil: "domcontentloaded" });
    await openUpdates(inviteePage);
    const alexInvite = inviteeUpdates.getByRole("article", {
      name: "Leen invited you to Payments",
    });
    await expect(alexInvite).toBeVisible();
    await alexInvite.getByRole("button", { name: "Decline", exact: true }).click();
    await expect(alexInvite).toBeHidden();

    await page.bringToFront();
    await page.evaluate(() => {
      window.dispatchEvent(new Event("visibilitychange"));
      window.dispatchEvent(new Event("focus"));
    });
    await expect(ownerUpdates.locator('[data-slot="inbox-workspace-notification"]')).toHaveCount(0);
  } finally {
    await inviteeContext?.close();
    await localEnv?.dispose();
    await disposeService?.();
    await core.stop();
    rmSync(root, { recursive: true, force: true });
  }
}

export async function nonMemberRequestsAccessScenario(
  { page, browser }: { page: Page; browser: Browser },
  deps: WorkspacesApiDeps,
) {
  const root = mkdtempSync("/tmp/sigo-workspace-access-request-");
  const core = await startCore(join(root, "core"), "workspace-access-request");
  let localEnv: LocalEnvironment | undefined;
  let disposeService: (() => Promise<void>) | undefined;
  let requesterContext: import("@playwright/test").BrowserContext | undefined;
  try {
    localEnv = await startLocalEnvironment({ root, coreSocket: core.socketPath });
    const { service } = await startLocalService({
      webOrigin: localEnv.origin,
      email: "recording",
    });
    disposeService = () => service.dispose();
    const d1 = await service.d1();
    const owner = await createTestAccount(d1, { name: "Leen", email: "leen@example.com" });
    const raj = await createTestAccount(d1, { name: "Raj Patel", email: "raj@example.com" });
    const nora = await createTestAccount(d1, {
      name: "Nora Kim",
      email: "nora.kim@example.com",
    });

    const created = await deps.api(service, owner.sessionToken, "/v1/workspaces", {
      method: "POST",
      body: { name: "Payments", key: "PAY", address: "payments", color: "tile-1" },
    });
    expect(created.ok).toBe(true);
    const { id: workspaceId } = (await created.json()) as { id: string };

    const serviceParam = encodeURIComponent(service.origin.origin);
    const taskLinkUrl = `${localEnv.origin}/payments/tasks/PAY-42?service=${serviceParam}`;
    const workbenchUrl = `${localEnv.href}?service=${serviceParam}`;

    // Non-member (Raj) opens a Task link -> sees DeskWorkspaceNoAccess `request` state without leaking Workspace or Task names.
    requesterContext = await browser.newContext(
      reviewOut ? { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 } : undefined,
    );
    const requesterPage = await requesterContext.newPage();
    await localEnv.signIn(requesterPage);
    await signInAs(requesterPage, service, raj.sessionToken);
    await requesterPage.goto(taskLinkUrl, { waitUntil: "domcontentloaded" });

    const noAccessMain = requesterPage.getByRole("main", { name: "No access" });
    await expect(noAccessMain.getByRole("heading", { name: "You need access" })).toBeVisible();
    await expect(noAccessMain).not.toContainText("Payments");
    await expect(noAccessMain).not.toContainText("PAY-42");
    await expect(noAccessMain).toContainText("Signed in as raj@example.com");
    await expect(noAccessMain.getByRole("button", { name: "Switch account" })).toBeVisible();
    if (reviewOut) {
      mkdirSync(reviewOut, { recursive: true });
      await requesterPage.screenshot({
        path: join(reviewOut, "desk-workspace-no-access-request.png"),
        animations: "disabled",
      });
    }

    await noAccessMain
      .getByRole("textbox", { name: "Message (optional)" })
      .fill("Helping on checkout retries");
    await noAccessMain.getByRole("button", { name: "Request access" }).click();

    // Transitions to `pending` state and persists across reload.
    await expect(noAccessMain.getByRole("heading", { name: "Request sent" })).toBeVisible();
    await expect(noAccessMain.getByRole("button", { name: "Withdraw request" })).toBeVisible();
    if (reviewOut) {
      await requesterPage.screenshot({
        path: join(reviewOut, "desk-workspace-no-access-pending.png"),
        animations: "disabled",
      });
    }
    await requesterPage.reload({ waitUntil: "domcontentloaded" });
    await expect(noAccessMain.getByRole("heading", { name: "Request sent" })).toBeVisible();

    // Owner opens workbench -> sees request in Updates, Share popover `Requests`, and Members `Pending`.
    await localEnv.signIn(page);
    await signInAs(page, service, owner.sessionToken);
    await page.goto(`${localEnv.origin}/payments/tasks?service=${serviceParam}`, {
      waitUntil: "domcontentloaded",
    });

    const ownerUpdates = await openUpdates(page);
    const requestRow = ownerUpdates.getByRole("article", {
      name: "Raj Patel asked to join Payments",
    });
    await expect(requestRow).toBeVisible();
    await expect(requestRow).toContainText("Helping on checkout retries");
    await expect(requestRow.getByRole("button", { name: "Role: Member" })).toBeVisible();

    // Share popover shows Requests section above People with access.
    await page
      .locator('[data-slot="workspace-top-bar"]')
      .getByRole("button", { name: "Invite", exact: true })
      .click();
    const shareCard = page.locator('[data-slot="workspace-share-card"]');
    await expect(shareCard.getByRole("heading", { name: "Requests · 1" })).toBeVisible();
    await expect(shareCard).toContainText("Raj Patel");
    await expect(shareCard).toContainText("raj@example.com");
    if (reviewOut) {
      await page.screenshot({
        path: join(reviewOut, "desk-workspace-share-requests.png"),
        animations: "disabled",
      });
    }

    // Workspace settings > Members > Pending shows Access requests subsection.
    await shareCard.getByRole("button", { name: "Manage members" }).click();
    const settingsDialog = page.getByRole("dialog", { name: "Workspace settings: Payments" });
    await settingsDialog.getByRole("radio", { name: "Pending, 1" }).click();
    const pendingRequests = settingsDialog.getByRole("list", { name: "Access requests" });
    await expect(pendingRequests.getByRole("listitem")).toHaveCount(1);
    await expect(pendingRequests).toContainText("Raj Patel");
    await settingsDialog.getByRole("button", { name: "Close Workspace settings" }).click();

    // Owner approves Raj directly from Updates.
    await requestRow.getByRole("button", { name: "Approve", exact: true }).click();
    await expect(requestRow).toBeHidden();

    // Requester refocuses/reopens the Task link -> now enters Payments directly and sees the outcome in Updates.
    await requesterPage.bringToFront();
    await requesterPage.goto(taskLinkUrl, { waitUntil: "domcontentloaded" });
    await expect(
      requesterPage.getByRole("button", { name: "Payments, switch Workspace" }),
    ).toBeVisible();
    await expect(requesterPage.getByRole("navigation", { name: "Breadcrumb" })).toContainText(
      "PAY-42",
    );

    const requesterUpdates = await openUpdates(requesterPage);
    const approvedRow = requesterUpdates.getByRole("article", {
      name: "Leen approved your request",
    });
    await expect(approvedRow).toBeVisible();
    await approvedRow.getByRole("button", { name: /Leen approved your request/ }).click();
    await expect(approvedRow).toBeHidden();

    // Second non-member (Nora) opens a revoked `/join/<token>` link -> clicks enabled Request access -> Owner declines -> Nora sees the outcome in Updates.
    const noraInviteRes = await deps.api(
      service,
      owner.sessionToken,
      `/v1/workspaces/${workspaceId}/invitations`,
      {
        method: "POST",
        body: { emails: [nora.email], role: "member" },
      },
    );
    expect(noraInviteRes.ok).toBe(true);
    const noraInviteBody = (await noraInviteRes.json()) as {
      results: { invitation: { id: string } }[];
    };
    const noraInvId = noraInviteBody.results[0]?.invitation.id ?? "";
    const sent = await service.sentEmails();
    const joinLink = sent[0]?.links[0] ?? "";
    const revokeRes = await deps.api(
      service,
      owner.sessionToken,
      `/v1/workspaces/${workspaceId}/invitations/${noraInvId}/revoke`,
      { method: "POST" },
    );
    expect(revokeRes.ok).toBe(true);

    await signInAs(requesterPage, service, nora.sessionToken);
    await requesterPage.goto(joinLink, { waitUntil: "domcontentloaded" });
    await expect(
      requesterPage.getByRole("heading", { name: "This invitation is no longer valid" }),
    ).toBeVisible();
    const requestBtn = requesterPage.getByRole("button", { name: "Request access" });
    await expect(requestBtn).toBeEnabled();
    await requestBtn.click();
    await expect(requesterPage.getByText(/Request sent\./)).toBeVisible();

    // Owner declines Nora's request from Updates -> Nora sees `Leen declined your request` in Updates.
    await page.bringToFront();
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    const noraRequestRow = ownerUpdates.getByRole("article", {
      name: "Nora Kim asked to join Payments",
    });
    await expect(noraRequestRow).toBeVisible();
    await noraRequestRow.getByRole("button", { name: "Decline", exact: true }).click();
    await expect(noraRequestRow).toBeHidden();

    await requesterPage.goto(workbenchUrl, { waitUntil: "domcontentloaded" });
    await openUpdates(requesterPage);
    const declinedRow = requesterUpdates.getByRole("article", {
      name: "Leen declined your request",
    });
    await expect(declinedRow).toBeVisible();
  } finally {
    await requesterContext?.close();
    await localEnv?.dispose();
    await disposeService?.();
    await core.stop();
    rmSync(root, { recursive: true, force: true });
  }
}

export async function ownerTransfersOwnershipScenario(
  { page, browser }: { page: Page; browser: Browser },
  deps: WorkspacesApiDeps,
) {
  const root = mkdtempSync("/tmp/sigo-workspace-transfer-");
  const core = await startCore(join(root, "core"), "workspace-transfer");
  let localEnv: LocalEnvironment | undefined;
  let disposeService: (() => Promise<void>) | undefined;
  let recipientContext: import("@playwright/test").BrowserContext | undefined;
  try {
    localEnv = await startLocalEnvironment({ root, coreSocket: core.socketPath });
    const { service } = await startLocalService({ webOrigin: localEnv.origin });
    disposeService = () => service.dispose();
    const d1 = await service.d1();
    const owner = await createTestAccount(d1, { name: "Leen", email: "leen@example.com" });
    const mei = await createTestAccount(d1, { name: "Mei", email: "mei@example.com" });
    const ken = await createTestAccount(d1, { name: "Ken", email: "ken@example.com" });
    const sam = await createTestAccount(d1, { name: "Sam", email: "sam@studio.dev" });

    const created = await deps.api(service, owner.sessionToken, "/v1/workspaces", {
      method: "POST",
      body: { name: "Payments", key: "PAY", address: "payments", color: "tile-1" },
    });
    expect(created.ok).toBe(true);
    const { id: workspaceId } = (await created.json()) as { id: string };
    await addWorkspaceMember(d1, workspaceId, mei, {
      invitedBy: owner,
      joinedAt: Date.now() - 20_000,
    });
    await addWorkspaceMember(d1, workspaceId, ken, {
      invitedBy: owner,
      joinedAt: Date.now() - 15_000,
    });
    await addWorkspaceMember(d1, workspaceId, sam, {
      role: "guest",
      invitedBy: owner,
      joinedAt: Date.now() - 10_000,
    });

    const workbenchUrl = `${localEnv.href}?service=${encodeURIComponent(service.origin.origin)}`;
    const workspacesUrl = `${localEnv.origin}/workspaces?service=${encodeURIComponent(service.origin.origin)}`;

    // Owner opens Workspace settings > General and opens `Transfer ownership…` to verify Members and disabled Guest.
    await localEnv.signIn(page);
    await signInAs(page, service, owner.sessionToken);
    await page.goto(workspacesUrl, { waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: "Payments, switch Workspace" }).click();
    await page.getByRole("menuitem", { name: "Workspace settings" }).click();
    const settingsDialog = page.getByRole("dialog", { name: "Workspace settings: Payments" });
    await settingsDialog.getByRole("button", { name: "Transfer ownership…" }).click();

    const transferDialog = page.getByRole("dialog", { name: "Transfer Payments" });
    await expect(transferDialog).toBeVisible();
    const radios = transferDialog.getByRole("radio");
    await expect(radios).toHaveCount(3);
    const guestRadio = transferDialog.getByRole("radio", { name: /Sam/ });
    await expect(guestRadio).toHaveAttribute("aria-disabled", "true");
    await expect(guestRadio).toContainText("Guest · Guests can’t become the Owner");
    if (reviewOut) {
      mkdirSync(reviewOut, { recursive: true });
      await page.screenshot({
        path: join(reviewOut, "desk-workspace-transfer-send.png"),
        animations: "disabled",
      });
    }
    await transferDialog.getByRole("button", { name: "Cancel" }).click();
    await expect(transferDialog).toBeHidden();

    // Owner switches to Members and initiates transfer to Mei via row menu `Make Owner…`.
    await settingsDialog.getByRole("button", { name: "Manage members" }).click();
    await settingsDialog.getByRole("button", { name: "Actions for Mei" }).click();
    await page.getByRole("menuitem", { name: "Make Owner…" }).click();
    await expect(transferDialog).toBeVisible();
    await expect(transferDialog.getByRole("radio", { name: /Mei/ })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    await transferDialog.getByRole("button", { name: "Send request" }).click();

    const waitingDialog = page.getByRole("dialog", { name: "Waiting for Mei" });
    await expect(waitingDialog).toBeVisible();
    await expect(waitingDialog).toContainText(
      "You asked Mei to take over Payments. Nothing changes until they accept.",
    );
    await expect(waitingDialog.getByRole("button", { name: "Cancel request" })).toBeVisible();
    if (reviewOut) {
      await page.screenshot({
        path: join(reviewOut, "desk-workspace-transfer-waiting.png"),
        animations: "disabled",
      });
    }
    await waitingDialog.getByRole("button", { name: "Done" }).click();
    await expect(waitingDialog).toBeHidden();

    // Recipient (Mei) sees the transfer in Updates, opens it, reviews impact, and accepts.
    recipientContext = await browser.newContext(
      reviewOut ? { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 } : undefined,
    );
    const recipientPage = await recipientContext.newPage();
    await localEnv.signIn(recipientPage);
    await signInAs(recipientPage, service, mei.sessionToken);
    await recipientPage.goto(workbenchUrl, { waitUntil: "domcontentloaded" });

    const recipientUpdates = await openUpdates(recipientPage);
    const transferRow = recipientUpdates.getByRole("article", {
      name: "Leen wants you to own Payments",
    });
    await expect(transferRow).toBeVisible();
    await expect(transferRow).toContainText("Transfer");
    await transferRow.getByRole("button", { name: /Leen wants you to own Payments/ }).click();

    const receiveDialog = recipientPage.getByRole("dialog", {
      name: "Become the Owner of Payments?",
    });
    await expect(receiveDialog).toBeVisible();
    await expect(receiveDialog).toContainText("Workspaces you own");
    await expect(receiveDialog).toContainText("0 → 1");
    if (reviewOut) {
      await recipientPage.screenshot({
        path: join(reviewOut, "desk-workspace-transfer-receive.png"),
        animations: "disabled",
      });
    }
    await receiveDialog.getByRole("button", { name: "Accept" }).click();
    await expect(receiveDialog).toBeHidden();
    await expect(recipientPage.getByText("You’re now the Owner of Payments")).toBeVisible();
    await expect(transferRow).toBeHidden();

    // Mei is now Owner in Workspace settings > Members and sees the transferred event in history.
    await recipientPage.getByRole("button", { name: "Payments, switch Workspace" }).click();
    await recipientPage.getByRole("menuitem", { name: "Workspace settings" }).click();
    const meiSettings = recipientPage.getByRole("dialog", {
      name: "Workspace settings: Payments",
    });
    await expect(meiSettings.getByRole("button", { name: "Transfer ownership…" })).toBeEnabled();
    await meiSettings.getByRole("button", { name: "Manage members" }).click();
    const meiMembers = meiSettings.getByRole("list", { name: "Members" });
    await expect(meiMembers.getByRole("listitem", { name: /^Mei, Owner/ })).toContainText("You");
    await expect(meiMembers.getByRole("listitem", { name: /^Leen, Member/ })).toBeVisible();
    await meiSettings.getByRole("button", { name: /Membership history/ }).click();
    await expect(meiSettings.getByRole("region", { name: "Membership history" })).toContainText(
      "Leen transferred ownership to Mei",
    );

    // Original Owner (Leen) receives the accepted notification in Updates and is now a Member.
    await page.bringToFront();
    await page.getByRole("button", { name: "Close Workspace settings" }).click();
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    const ownerUpdates = await openUpdates(page);
    const acceptedNotif = ownerUpdates.getByRole("article", {
      name: "Mei is now the Owner of Payments",
    });
    await expect(acceptedNotif).toBeVisible();
    await acceptedNotif.getByRole("button", { name: /Mei is now the Owner of Payments/ }).click();

    const outcomeDialog = page.getByRole("dialog", {
      name: "Mei is now the Owner of Payments",
    });
    await expect(outcomeDialog).toBeVisible();
    await expect(outcomeDialog).toContainText(
      "Payments runs on Mei’s plan. You’re a Member and keep your access.",
    );
    if (reviewOut) {
      await page.screenshot({
        path: join(reviewOut, "desk-workspace-transfer-accepted.png"),
        animations: "disabled",
      });
    }
    await outcomeDialog.getByRole("button", { name: "OK" }).click();
    await expect(outcomeDialog).toBeHidden();
    await expect(acceptedNotif).toBeHidden();

    // Opening Workspace settings > General as Leen now shows the Member view (`Leave Workspace…`).
    await page.getByRole("button", { name: "Payments, switch Workspace" }).click();
    await page.getByRole("menuitem", { name: "Workspace settings" }).click();
    await expect(settingsDialog.getByRole("button", { name: "Leave Workspace…" })).toBeEnabled();
  } finally {
    await recipientContext?.close();
    await localEnv?.dispose();
    await disposeService?.();
    await core.stop();
    rmSync(root, { recursive: true, force: true });
  }
}
