import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import { certifyGrantChange } from "../../apps/server/test/grant-fixtures.ts";
import { addWorkspaceMember } from "../../apps/server/test/workspaces.ts";
import { signInAs, startLocalService } from "./account-fixture.ts";
import { startCore } from "./core-fixture.ts";
import { startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";
import {
  createsWorkspaceScenario,
  explainsServiceWithoutWorkspacesScenario,
} from "./workspaces-create-scenarios.ts";
import {
  inviteeJoinsFromInboxScenario,
  nonMemberRequestsAccessScenario,
  ownerTransfersOwnershipScenario,
} from "./workspaces-inbox-scenarios.ts";
import { inviteLinkScenario } from "./workspaces-invite-scenarios.ts";
import {
  ownerChangesNameScenario,
  ownerChangesRolesScenario,
  ownerInvitesByEmailScenario,
} from "./workspaces-settings-scenarios.ts";

// Shared Workspaces (SIGO-476): open the Workspaces view from the sidebar footer, create a Workspace from the switcher, and see it
// there; a key already used by another of your Workspaces is reported by the API Worker. Runs on the protocol fixture core
// unless SIGO_TEST_HC is set; the API Worker is the built Worker on miniflare D1.

const reviewOut = process.env["SIGO_DESIGN_REVIEW_OUT"];

function api(
  service: Awaited<ReturnType<typeof startLocalService>>["service"],
  token: string,
  path: string,
  init: { method?: string; body?: unknown } = {},
) {
  return service.fetch(path, {
    method: init.method ?? "GET",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    ...(init.body !== undefined && { body: JSON.stringify(init.body) }),
  });
}

test.describe("Workspaces: create and list", () => {
  test.setTimeout(90_000);

  test("creates a Workspace from the switcher and shows it there", async ({ page }) => {
    await createsWorkspaceScenario({ page });
  });

  test("reports a key the server knows is taken", async ({ page }) => {
    const root = mkdtempSync("/tmp/sigo-workspaces-taken-");
    const core = await startCore(join(root, "core"), "workspaces-taken");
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
          "INSERT INTO workspace_key_aliases (workspace_id, owner_account_id, key, retired_at) VALUES ('gone', ?, 'OLD', ?)",
        )
        .bind(account.accountId, Date.now())
        .run();

      await localEnv.signIn(page);
      await signInAs(page, service, account.sessionToken);
      await page.goto(
        `${localEnv.href}?service=${encodeURIComponent(service.origin.origin)}&workspaces=open`,
        { waitUntil: "domcontentloaded" },
      );
      await expect(
        page.getByRole("heading", { name: "One place for your team’s work" }),
      ).toBeVisible();
      await page.getByRole("button", { name: "New Workspace", exact: true }).click();
      const dialog = page.getByRole("dialog", { name: "New Workspace" });
      await dialog.getByRole("textbox", { name: "Workspace name" }).fill("Old things");
      await dialog.getByRole("textbox", { name: "Workspace key" }).fill("OLD");
      await dialog.getByRole("button", { name: "Create Workspace" }).click();
      await expect(dialog.getByRole("alert")).toHaveText(
        "You already use OLD for another Workspace or as a former key.",
      );
      await expect(dialog.getByRole("button", { name: "Create Workspace" })).toBeDisabled();
    } finally {
      await localEnv?.dispose();
      await disposeService?.();
      await core.stop();
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("explains a Service without Workspaces and a failed load, and recovers on Try again", async ({
    page,
  }) => {
    await explainsServiceWithoutWorkspacesScenario({ page });
  });
});

// Workspace settings > General (SIGO-477, board DeskWorkspaceGeneral): the Owner edits name, key, and color in place; a change
// made elsewhere surfaces as a conflict that shows the latest values; Members read the page without edit controls.
test.describe("Workspaces: settings General", () => {
  test.setTimeout(90_000);

  async function withWorkbench(
    name: string,
    run: (context: {
      service: Awaited<ReturnType<typeof startLocalService>>["service"];
      open: (sessionToken: string) => Promise<void>;
    }) => Promise<void>,
    page: import("@playwright/test").Page,
  ) {
    const root = mkdtempSync(`/tmp/sigo-${name}-`);
    const core = await startCore(join(root, "core"), name);
    let localEnv: LocalEnvironment | undefined;
    let disposeService: (() => Promise<void>) | undefined;
    try {
      const env = await startLocalEnvironment({ root, coreSocket: core.socketPath });
      localEnv = env;
      const { service } = await startLocalService({ webOrigin: env.origin });
      disposeService = () => service.dispose();
      await run({
        service,
        open: async (sessionToken) => {
          await env.signIn(page);
          await signInAs(page, service, sessionToken);
          await page.goto(
            `${env.href}?service=${encodeURIComponent(service.origin.origin)}&workspaces=open`,
            { waitUntil: "domcontentloaded" },
          );
        },
      });
    } finally {
      await localEnv?.dispose();
      await disposeService?.();
      await core.stop();
      rmSync(root, { recursive: true, force: true });
    }
  }

  function api(
    service: Awaited<ReturnType<typeof startLocalService>>["service"],
    token: string,
    path: string,
    init: { method?: string; body?: unknown } = {},
  ) {
    return service.fetch(path, {
      method: init.method ?? "GET",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      ...(init.body !== undefined && { body: JSON.stringify(init.body) }),
    });
  }

  test("the Owner changes name, key, and color and sees a conflicting change", async ({ page }) => {
    await ownerChangesNameScenario({ page }, { withWorkbench, api });
  });

  test("the Owner deletes a Workspace and restores it from Recently deleted", async ({ page }) => {
    await withWorkbench(
      "workspace-delete",
      async ({ service, open }) => {
        const d1 = await service.d1();
        const owner = await createTestAccount(d1, { name: "Zio", email: "zio@example.com" });
        const member = await createTestAccount(d1, { name: "Ada", email: "ada@example.com" });
        const post = async (body: unknown) =>
          (await (
            await api(service, owner.sessionToken, "/v1/workspaces", { method: "POST", body })
          ).json()) as { id: string; version: number };
        const workspace = await post({
          name: "Payments",
          key: "PAY",
          address: "payments",
          color: "tile-2",
        });
        await post({ name: "Platform", key: "PLT", address: "platform", color: "tile-1" });
        const launch = await post({
          name: "Launch",
          key: "LCH",
          address: "launch",
          color: "tile-3",
        });
        await addWorkspaceMember(d1, workspace.id, member, { invitedBy: owner });
        // Launch was deleted six and a half days ago, so it is in its last restorable day.
        const removed = await api(service, owner.sessionToken, `/v1/workspaces/${launch.id}`, {
          method: "DELETE",
          body: { version: launch.version },
        });
        expect(removed.status).toBe(200);
        await certifyGrantChange(d1, launch.id, () =>
          d1
            .prepare("UPDATE workspaces SET deleted_at = ? WHERE id = ?")
            .bind(Date.now() - 6.5 * 24 * 60 * 60 * 1000, launch.id)
            .run(),
        );
        const memberWorkspaces = async () =>
          (
            (await (await api(service, member.sessionToken, "/v1/workspaces")).json()) as {
              name: string;
            }[]
          ).map(({ name }) => name);

        await open(owner.sessionToken);
        await page.getByRole("button", { name: "Payments, switch Workspace" }).click();
        await page.getByRole("menuitem", { name: "Workspace settings" }).click();
        const settings = page.getByRole("dialog", { name: "Workspace settings: Payments" });
        await settings.getByRole("button", { name: "Delete Workspace…" }).click();
        const confirm = page.getByRole("alertdialog", { name: "Delete Payments?" });
        await expect(confirm).toBeVisible();
        await expect(confirm.getByRole("button", { name: "Cancel" })).toBeFocused();
        const deadline = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toLocaleDateString(
          "en-US",
          { month: "short", day: "numeric" },
        );
        await expect(confirm).toContainText("Payments disappears for all 2 members right away.");
        await expect(confirm).toContainText(
          `You can restore it from Recently deleted in the Workspace switcher until ${deadline}.`,
        );
        await expect(confirm.getByRole("textbox")).toHaveCount(0);
        if (reviewOut) {
          mkdirSync(reviewOut, { recursive: true });
          await page.screenshot({
            path: join(reviewOut, "workspace-delete-confirm.png"),
            animations: "disabled",
          });
        }
        await confirm.getByRole("button", { name: "Delete Workspace" }).click();

        await expect(confirm).toBeHidden();
        await expect(page).not.toHaveURL(/workspaceSettings=/);
        await expect(
          page.getByRole("button", { name: "Platform, switch Workspace" }),
        ).toBeVisible();
        expect(await memberWorkspaces()).toEqual([]);

        await page.getByRole("button", { name: "Platform, switch Workspace" }).click();
        const menu = page.getByRole("menu", { name: "Workspaces" });
        const recent = menu.getByRole("group", { name: "Recently deleted" });
        await expect(recent.getByLabel("Payments, deleted, 6 days left")).toBeVisible();
        const urgent = recent.getByLabel("Launch, deleted, Less than 1 day left");
        await expect(urgent).toBeVisible();
        await expect(menu.getByRole("menuitemradio", { name: "Payments" })).toHaveCount(0);
        if (reviewOut)
          await page.screenshot({
            path: join(reviewOut, "workspace-recently-deleted.png"),
            animations: "disabled",
          });

        await recent.getByRole("menuitem", { name: "Restore Payments" }).click();
        await expect(menu.getByRole("menuitemradio", { name: "Payments" })).toBeVisible();
        await expect(recent.getByLabel(/^Payments, deleted/)).toHaveCount(0);
        await expect(urgent).toBeVisible();
        const restored = (await (
          await api(service, owner.sessionToken, `/v1/workspaces/${workspace.id}`)
        ).json()) as Record<string, unknown>;
        expect(restored).toMatchObject({
          name: "Payments",
          key: "PAY",
          color: "tile-2",
          memberCount: 2,
        });
        expect(await memberWorkspaces()).toEqual(["Payments"]);
      },
      page,
    );
  });

  test("the Workspace opens and its menu stays open while access is checked", async ({ page }) => {
    await withWorkbench(
      "workspace-menu-access",
      async ({ service, open }) => {
        const owner = await createTestAccount(await service.d1(), { name: "Zio" });
        const created = await api(service, owner.sessionToken, "/v1/workspaces", {
          method: "POST",
          body: { name: "Payments", key: "PAY", address: "payments", color: "tile-1" },
        });
        expect(created.ok).toBe(true);
        let releaseCheck = () => {};
        const checked = new Promise<void>((resolve) => {
          releaseCheck = resolve;
        });
        await page.route(/\/v1\/workspaces\/[^/]+\/recovery$/, async (route) => {
          await checked;
          await route.continue();
        });
        await open(owner.sessionToken);
        await expect(page.getByRole("button", { name: "New Task" })).toBeVisible();
        await page.getByRole("button", { name: "Payments, switch Workspace" }).click();
        const menu = page.getByRole("menu", { name: "Workspaces" });
        await expect(menu).toBeVisible();
        const answered = page.waitForResponse(/\/v1\/workspaces\/[^/]+\/recovery$/);
        releaseCheck();
        await answered;
        await expect(menu).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(menu).toBeHidden();
      },
      page,
    );
  });

  test("a Member reads General without edit controls", async ({ page }) => {
    await withWorkbench(
      "workspace-general-member",
      async ({ service, open }) => {
        const d1 = await service.d1();
        const owner = await createTestAccount(d1, { name: "Owner", email: "owner@example.com" });
        const member = await createTestAccount(d1, { name: "Ada", email: "ada@example.com" });
        const created = await api(service, owner.sessionToken, "/v1/workspaces", {
          method: "POST",
          body: { name: "Payments", key: "PAY", address: "payments", color: "tile-1" },
        });
        const workspace = (await created.json()) as { id: string };
        await addWorkspaceMember(d1, workspace.id, member, { invitedBy: owner });

        await open(member.sessionToken);
        await page.getByRole("button", { name: "Payments, switch Workspace" }).click();
        await page.getByRole("menuitem", { name: "Workspace settings" }).click();
        const dialog = page.getByRole("dialog", { name: "Workspace settings: Payments" });
        await expect(
          dialog.getByText(
            "Only Workspace Owners can change the name, key, URL, and color, or delete the Workspace.",
          ),
        ).toBeVisible();
        await expect(dialog.getByText("Workspace URL", { exact: true })).toBeVisible();
        await expect(dialog.getByRole("textbox")).toHaveCount(0);
        await expect(dialog.getByRole("radio")).toHaveCount(0);
        await expect(dialog.getByRole("img", { name: "Color 1" })).toBeVisible();
        await expect(dialog.getByText("PAY", { exact: true })).toBeVisible();
        await expect(dialog.getByText("Shared with 2 members")).toBeVisible();
        await expect(dialog.getByRole("button", { name: "View members" })).toBeVisible();
        await expect(
          dialog.getByText(
            "You lose access to its Tasks. Your Bots leave with you, and their in-progress work on this Workspace stops.",
          ),
        ).toBeVisible();
        await expect(dialog.getByRole("region", { name: "Danger zone" })).toHaveCount(0);
        await expect(dialog.getByRole("button", { name: "Delete Workspace…" })).toHaveCount(0);
        if (reviewOut) {
          mkdirSync(reviewOut, { recursive: true });
          await page.screenshot({ path: join(reviewOut, "workspace-general-member.png") });
        }
      },
      page,
    );
  });

  test("Members lists people for every member, with emails, filters, and search", async ({
    page,
  }) => {
    await withWorkbench(
      "workspace-members",
      async ({ service, open }) => {
        const d1 = await service.d1();
        const owner = await createTestAccount(d1, { name: "Leen", email: "leen@example.com" });
        const member = await createTestAccount(d1, { name: "Mei", email: "mei@example.com" });
        const guest = await createTestAccount(d1, { name: "Sam", email: "sam@studio.dev" });
        const created = await api(service, owner.sessionToken, "/v1/workspaces", {
          method: "POST",
          body: { name: "Payments", key: "PAY", address: "payments", color: "tile-1" },
        });
        const workspace = (await created.json()) as { id: string };
        await addWorkspaceMember(d1, workspace.id, member, { invitedBy: owner });
        await addWorkspaceMember(d1, workspace.id, guest, { role: "guest", via: "link" });

        await open(owner.sessionToken);
        await page.getByRole("button", { name: "Payments, switch Workspace" }).click();
        await page.getByRole("menuitem", { name: "Workspace settings" }).click();
        const dialog = page.getByRole("dialog", { name: "Workspace settings: Payments" });
        await dialog.getByRole("button", { name: "Manage members" }).click();
        await expect(dialog.getByRole("heading", { name: "Members", level: 3 })).toBeVisible();
        await expect(dialog.getByRole("link", { name: "Members" })).toHaveCount(0);
        const people = dialog.getByRole("list", { name: "Members" });
        await expect(people.getByRole("listitem")).toHaveCount(3);
        const leen = people.getByRole("listitem", {
          name: /^Leen, Owner, joined .* created the workspace$/,
        });
        await expect(leen).toContainText("You");
        await expect(leen).toContainText("leen@example.com");
        await expect(
          people.getByRole("listitem", { name: /^Mei, Member, joined .* via invitation$/ }),
        ).toContainText("mei@example.com");
        await expect(
          people.getByRole("listitem", { name: /^Sam, Guest, joined .* via invite link$/ }),
        ).toContainText("sam@studio.dev");
        await expect(dialog.getByRole("radio", { name: "Members, 2" })).toBeVisible();
        if (reviewOut) {
          mkdirSync(reviewOut, { recursive: true });
          await page.screenshot({ path: join(reviewOut, "workspace-members-owner.png") });
        }

        await dialog.getByRole("radio", { name: "Guests, 1" }).click();
        await expect(people.getByRole("listitem")).toHaveCount(1);
        await expect(people.getByRole("listitem").first()).toHaveAccessibleName(/^Sam, Guest/);
        await dialog.getByRole("radio", { name: "All, 3" }).click();
        await dialog.getByRole("searchbox", { name: "Filter by name or email" }).fill("MEI@");
        await expect(people.getByRole("listitem")).toHaveCount(1);
        await expect(people.getByRole("listitem").first()).toHaveAccessibleName(/^Mei, Member/);
        await dialog.getByRole("searchbox", { name: "Filter by name or email" }).fill("nobody");
        await expect(dialog.getByText("No one matches this filter.")).toBeVisible();

        await open(guest.sessionToken);
        await page.getByRole("button", { name: "Payments, switch Workspace" }).click();
        await page.getByRole("menuitem", { name: "Workspace settings" }).click();
        await dialog.getByRole("link", { name: "Members" }).click();
        await expect(people.getByRole("listitem")).toHaveCount(3);
        await expect(dialog.getByText(/@/)).toHaveCount(0);
        await expect(people.getByRole("listitem", { name: /^Sam, Guest/ })).toContainText("You");
        await expect(
          dialog.getByText("Only Leen, the Owner, can change roles or remove people."),
        ).toBeVisible();
        await dialog.getByRole("searchbox", { name: "Filter by name" }).fill("le");
        await expect(people.getByRole("listitem")).toHaveCount(1);
        if (reviewOut) {
          await dialog.getByRole("searchbox", { name: "Filter by name" }).fill("");
          await page.screenshot({ path: join(reviewOut, "workspace-members-guest.png") });
        }
      },
      page,
    );
  });

  test("Owner changes roles, inspects history, removes a member, and the removed member sees no-access", async ({
    page,
    browser,
  }) => {
    await ownerChangesRolesScenario({ page, browser }, { withWorkbench, api });
  });

  test("Owner invites by email, invitee previews and joins via /join, and both see each other in Members", async ({
    page,
    browser,
  }) => {
    await ownerInvitesByEmailScenario({ page, browser }, { withWorkbench, api });
  });
});

// Workspace topbar Share popover and `Members can invite` toggle (SIGO-587, board DeskWorkspaceShare & DeskWorkspaceMembers):
// topbar avatar stack (up to 4 + +N) and Invite button visibility by role & toggle, collaborator suggestions from
// another shared Workspace, pasting multiple emails -> optimistic pending rows + toast + collapse, and Members toggle.
test.describe("Workspaces: topbar Share popover and Members can invite", () => {
  test.setTimeout(90_000);

  test("topbar Share popover pastes multiple emails, suggests collaborators, and toggles Members can invite", async ({
    browser,
    page,
  }) => {
    const root = mkdtempSync("/tmp/sigo-workspace-share-");
    const core = await startCore(join(root, "core"), "workspace-share");
    let localEnv: LocalEnvironment | undefined;
    let disposeService: (() => Promise<void>) | undefined;
    let memberContext: import("@playwright/test").BrowserContext | undefined;
    let guestContext: import("@playwright/test").BrowserContext | undefined;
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
      const ana = await createTestAccount(d1, { name: "Ana", email: "ana@example.com" });
      const ken = await createTestAccount(d1, { name: "Ken", email: "ken.sato@example.com" });
      const sam = await createTestAccount(d1, { name: "Sam", email: "sam.rivera@example.com" });
      const joy = await createTestAccount(d1, { name: "Joy Chen", email: "joy.chen@example.com" });

      // Primary Workspace with 5 members (Owner + 3 Members + 1 Guest) so avatar stack shows 4 + "+1".
      const created = await service.fetch("/v1/workspaces", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${owner.sessionToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          name: "Payments",
          key: "PAY",
          address: "payments",
          color: "tile-1",
        }),
      });
      expect(created.status).toBe(201);
      const workspace = (await created.json()) as { id: string };
      await addWorkspaceMember(d1, workspace.id, mei, { role: "member" });
      await addWorkspaceMember(d1, workspace.id, ana, { role: "member" });
      await addWorkspaceMember(d1, workspace.id, ken, { role: "member" });
      await addWorkspaceMember(d1, workspace.id, sam, { role: "guest" });

      // Secondary Workspace shared with Joy Chen so Joy appears as a collaborator suggestion in Payments.
      const otherWorkspace = await service.fetch("/v1/workspaces", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${owner.sessionToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          name: "Platform",
          key: "PLT",
          address: "platform",
          color: "tile-2",
        }),
      });
      expect(otherWorkspace.status).toBe(201);
      const otherWorkspaceData = (await otherWorkspace.json()) as { id: string };
      await addWorkspaceMember(d1, otherWorkspaceData.id, joy, { role: "member" });

      // Owner opens Payments and sees avatar stack (+1) and Invite button.
      await localEnv.signIn(page);
      await signInAs(page, service, owner.sessionToken);
      const paymentsUrl = `${localEnv.href}?service=${encodeURIComponent(service.origin.origin)}&workspaces=${workspace.id}`;
      await page.goto(paymentsUrl, { waitUntil: "domcontentloaded" });

      const topBar = page.locator('[data-slot="workspace-top-bar"]');
      const avatarStack = topBar.getByRole("button", { name: "People with access: 5" });
      await expect(avatarStack).toBeVisible();
      await expect(avatarStack).toContainText("+1");
      await expect(topBar.getByRole("button", { name: "Invite", exact: true })).toBeVisible();

      // Clicking the avatar stack opens the Share popover.
      await avatarStack.click();
      const shareCard = page.locator('[data-slot="workspace-share-card"]');
      await expect(shareCard).toBeVisible();
      await expect(shareCard.getByRole("heading", { name: "Invite to Payments" })).toBeVisible();
      await expect(shareCard).toContainText("leen@example.com");

      // Typing suggests collaborator Joy Chen from Platform; picking it creates a chip.
      const emailInput = shareCard.getByRole("textbox", { name: "Add emails" });
      await emailInput.fill("jo");
      const suggestions = shareCard.getByRole("listbox", { name: "Suggestions" });
      await expect(suggestions).toBeVisible();
      await suggestions.getByRole("option", { name: /Joy Chen/ }).click();
      await expect(
        shareCard.getByRole("button", { name: "Remove joy.chen@example.com" }),
      ).toBeVisible();

      // Pasting multiple emails (comma, space, newline) splits into chips, flags malformed and already-in-Workspace.
      await emailInput.evaluate((input) => {
        const dt = new DataTransfer();
        dt.setData(
          "text/plain",
          "jonas@example.com, priya@example.com\nnot-an-email ken.sato@example.com",
        );
        input.dispatchEvent(
          new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }),
        );
      });
      await expect(
        shareCard.getByRole("button", { name: "Remove jonas@example.com" }),
      ).toBeVisible();
      await expect(
        shareCard.getByRole("button", { name: "Remove priya@example.com" }),
      ).toBeVisible();
      await expect(shareCard.getByText("Ken · Already in Payments")).toBeVisible();

      // Clicking Invite sends the 3 valid emails and immediately shows pending rows + toast + collapse (>6 rows).
      await shareCard.getByRole("button", { name: "Invite", exact: true }).click();
      await expect(page.getByText("Invited 3 people")).toBeVisible();
      await expect(shareCard).toContainText("joy.chen@example.com");
      await expect(shareCard).toContainText("jonas@example.com");
      await expect(shareCard).toContainText("priya@example.com");
      await expect(shareCard).toContainText(/Invited · expires in [67] days/);

      const showAll = shareCard.getByRole("button", { name: "Show all 8" });
      await expect(showAll).toBeVisible();
      await showAll.click();
      await expect(showAll).toBeHidden();
      await expect(shareCard).toContainText("Sam");

      // Manage members jumps straight to Workspace settings > Members.
      await shareCard.getByRole("button", { name: "Manage members" }).click();
      const settingsDialog = page.getByRole("dialog", { name: "Workspace settings: Payments" });
      await expect(settingsDialog).toBeVisible();
      const invitationsGroup = settingsDialog.getByRole("region", { name: "Invitations" });
      const membersCanInviteSwitch = invitationsGroup.getByRole("switch", {
        name: "Members can invite",
      });
      await expect(membersCanInviteSwitch).toHaveAttribute("aria-checked", "true");

      // Member sees Invite button while Members can invite is on; Member view hides emails.
      memberContext = await browser.newContext();
      const memberPage = await memberContext.newPage();
      await localEnv.signIn(memberPage);
      await signInAs(memberPage, service, mei.sessionToken);
      await memberPage.goto(paymentsUrl, { waitUntil: "domcontentloaded" });
      const memberTopBar = memberPage.locator('[data-slot="workspace-top-bar"]');
      const memberInviteBtn = memberTopBar.getByRole("button", { name: "Invite", exact: true });
      await expect(memberInviteBtn).toBeVisible();
      await memberInviteBtn.click();
      const memberShareCard = memberPage.locator('[data-slot="workspace-share-card"]');
      await expect(memberShareCard).toBeVisible();
      await expect(memberShareCard).not.toContainText("leen@example.com");
      await expect(memberShareCard.getByRole("button", { name: "View members" })).toBeVisible();
      await memberPage.keyboard.press("Escape");

      // Guest never sees Invite button.
      guestContext = await browser.newContext();
      const guestPage = await guestContext.newPage();
      await localEnv.signIn(guestPage);
      await signInAs(guestPage, service, sam.sessionToken);
      await guestPage.goto(paymentsUrl, { waitUntil: "domcontentloaded" });
      const guestTopBar = guestPage.locator('[data-slot="workspace-top-bar"]');
      await expect(
        guestTopBar.getByRole("button", { name: "People with access: 5" }),
      ).toBeVisible();
      await expect(guestTopBar.getByRole("button", { name: "Invite", exact: true })).toHaveCount(0);

      // Owner turns off Members can invite -> Member loses Invite button on focus/refresh.
      await membersCanInviteSwitch.click();
      await expect(membersCanInviteSwitch).toHaveAttribute("aria-checked", "false");

      await memberPage.bringToFront();
      await memberPage.evaluate(() => window.dispatchEvent(new Event("focus")));
      await expect(memberInviteBtn).toHaveCount(0);
    } finally {
      await memberContext?.close();
      await guestContext?.close();
      await localEnv?.dispose();
      await disposeService?.();
      await core.stop();
      rmSync(root, { recursive: true, force: true });
    }
  });
});

// Invitations, access requests and transfer outcomes open from Tasks > Updates (0272).
test.describe("Workspaces: Updates and notifications", () => {
  test.setTimeout(90_000);

  test("invitee joins from Updates, appears in Members, and informational notifications clear on read", async ({
    page,
    browser,
  }) => {
    await inviteeJoinsFromInboxScenario({ page, browser }, { api });
  });

  test("non-member opens Task link, requests access, Owner approves in Updates, and requester opens the Workspace", async ({
    page,
    browser,
  }) => {
    await nonMemberRequestsAccessScenario({ page, browser }, { api });
  });

  test("Owner initiates ownership transfer, recipient accepts in Updates, and roles swap", async ({
    page,
    browser,
  }) => {
    await ownerTransfersOwnershipScenario({ page, browser }, { api });
  });
});

// Reusable Workspace Invite link (ADR-0052, SIGO-588, boards DeskWorkspaceShare `linkOn`, DeskWorkspaceMembers, WebWorkspaceJoin `source=link`):
// Owner turns on and copies the Invite link in the Share popover -> another account previews signed-out and signed-in,
// joins via `/join/<token>`, and appears in Members `via invite link` -> Owner changes expiry and resets the link with
// confirmation -> old copied link shows `This invite link no longer works` (with `Request access` hidden until SIGO-589).
test.describe("Workspaces: Invite link", () => {
  test.setTimeout(90_000);

  test("Owner enables and copies Invite link, another account joins via /join, and reset invalidates the old link", async ({
    page,
    browser,
  }) => {
    await inviteLinkScenario({ page, browser }, { api });
  });
});
