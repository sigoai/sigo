import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import { addWorkspaceMember } from "../../apps/server/test/workspaces.ts";
import { signInAs, startLocalService } from "./account-fixture.ts";
import { startCore } from "./core-fixture.ts";
import { startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";

// Shared Workspaces (SIGO-476): open the Workspaces view from the sidebar footer, create a Workspace from the switcher, and see it
// there; a key already used by another of your Workspaces is reported by the API Worker. Runs on the protocol fixture core
// unless SIGO_TEST_HC is set; the API Worker is the built Worker on miniflare D1.

const reviewOut = process.env["SIGO_DESIGN_REVIEW_OUT"];

test.describe("Workspaces: create and list", () => {
  test.setTimeout(90_000);

  test("creates a Workspace from the switcher and shows it there", async ({ page }) => {
    const root = mkdtempSync("/tmp/sigo-workspaces-");
    const core = await startCore(join(root, "core"), "workspaces");
    let localEnv: LocalEnvironment | undefined;
    let disposeService: (() => Promise<void>) | undefined;
    try {
      localEnv = await startLocalEnvironment({ root, coreSocket: core.socketPath });
      const { service } = await startLocalService({ webOrigin: localEnv.origin });
      disposeService = () => service.dispose();
      const account = await createTestAccount(await service.d1(), { name: "Zio" });
      // A Workspace created through the API, so the dialog must avoid its key and color.
      const seeded = await service.fetch("/v1/workspaces", {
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
      await sidebar.getByRole("link", { name: "Workspaces", exact: true }).click();
      const switcher = page.getByRole("button", { name: "Payments, switch Workspace" });
      await expect(switcher).toBeVisible();
      await expect(page.getByText("Only you", { exact: true })).toBeVisible();

      await switcher.click();
      const menu = page.getByRole("menu", { name: "Workspaces" });
      await expect(menu.getByRole("menuitemradio", { name: "Payments, private" })).toHaveAttribute(
        "aria-checked",
        "true",
      );
      await menu.getByRole("menuitem", { name: "New Workspace…" }).click();

      const dialog = page.getByRole("dialog", { name: "New Workspace" });
      const name = dialog.getByRole("textbox", { name: "Workspace name" });
      const key = dialog.getByRole("textbox", { name: "Workspace key" });
      const create = dialog.getByRole("button", { name: "Create Workspace" });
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
        await page.screenshot({ path: join(reviewOut, "new-workspace-suggested.png") });
      }

      await key.fill("mobile");
      await expect(key).toHaveValue("MOBILE");
      await expect(dialog.getByRole("alert")).toHaveText("Use 2–5 letters, A–Z.");
      await expect(create).toBeDisabled();

      await key.fill("PAY");
      await expect(dialog.getByRole("alert")).toHaveText(
        "You already use PAY for another Workspace or as a former key.",
      );

      await key.fill("MOB");
      await dialog.getByRole("radio", { name: "Color 3, unused" }).click();
      await create.click();
      await expect(dialog).toBeHidden();

      const created = page.getByRole("button", { name: "Mobile app, switch Workspace" });
      await expect(created).toBeVisible();
      await expect(page).toHaveURL(/[?&]workspaces=[0-9a-f-]{36}/);
      await created.click();
      await expect(menu.getByRole("menuitemradio")).toHaveText([
        /Payments\s*PAY/,
        /Mobile app\s*MOB/,
      ]);
      await expect(
        menu.getByRole("menuitemradio", { name: "Mobile app, private" }),
      ).toHaveAttribute("aria-checked", "true");
      if (reviewOut) await page.screenshot({ path: join(reviewOut, "workspace-switcher.png") });

      // The API agrees: the creator is the Owner of both Workspaces.
      const listed = await service.fetch("/v1/workspaces", {
        headers: { Authorization: `Bearer ${account.sessionToken}` },
      });
      const workspaces: unknown = await listed.json();
      expect(workspaces).toEqual([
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
        page.getByRole("heading", { name: "Create your first Workspace" }),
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
    const root = mkdtempSync("/tmp/sigo-workspaces-status-");
    const core = await startCore(join(root, "core"), "workspaces-status");
    let localEnv: LocalEnvironment | undefined;
    let disposeService: (() => Promise<void>) | undefined;
    try {
      localEnv = await startLocalEnvironment({ root, coreSocket: core.socketPath });
      const { service } = await startLocalService({ webOrigin: localEnv.origin });
      disposeService = () => service.dispose();
      const account = await createTestAccount(await service.d1(), { name: "Zio" });
      const isList = (url: URL) =>
        url.origin === service.origin.origin && url.pathname === "/v1/workspaces";
      // An older or self-hosted Service has no Workspace API at all.
      await page.route(isList, (route) => route.fulfill({ status: 404, body: "" }));

      await localEnv.signIn(page);
      await signInAs(page, service, account.sessionToken);
      const workspacesHref = `${localEnv.href}?service=${encodeURIComponent(service.origin.origin)}&workspaces=open`;
      await page.goto(workspacesHref, { waitUntil: "domcontentloaded" });
      const card = page.getByRole("region", { name: "Workspaces" });
      await expect(
        card.getByRole("heading", { name: "Workspaces are not available on this Service" }),
      ).toBeVisible();
      await expect(card.getByRole("button")).toHaveCount(0);
      await expect(page.getByRole("heading", { name: "Workspaces", level: 1 })).toBeVisible();
      await expect(page.getByRole("button", { name: "Workspaces, switch Workspace" })).toHaveCount(
        0,
      );

      // A Service failure is retried in the background, then offered as Try again.
      await page.unroute(isList);
      await page.route(isList, (route) => route.fulfill({ status: 500, body: "boom" }));
      await page.reload({ waitUntil: "domcontentloaded" });
      await expect(card.getByRole("heading", { name: "Could not load Workspaces" })).toBeVisible({
        timeout: 15_000,
      });

      await page.unroute(isList);
      await card.getByRole("button", { name: "Try again" }).click();
      await expect(
        card.getByRole("heading", { name: "Create your first Workspace" }),
      ).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Workspaces, switch Workspace" }),
      ).toBeVisible();
    } finally {
      await localEnv?.dispose();
      await disposeService?.();
      await core.stop();
      rmSync(root, { recursive: true, force: true });
    }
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
    await withWorkbench(
      "workspace-general",
      async ({ service, open }) => {
        const owner = await createTestAccount(await service.d1(), { name: "Zio" });
        const created = await api(service, owner.sessionToken, "/v1/workspaces", {
          method: "POST",
          body: { name: "Payments", key: "PAY", color: "tile-1" },
        });
        const workspace = (await created.json()) as { id: string };
        await api(service, owner.sessionToken, "/v1/workspaces", {
          method: "POST",
          body: { name: "Platform", key: "PLT", color: "tile-2" },
        });
        const current = async () =>
          (await (
            await api(service, owner.sessionToken, `/v1/workspaces/${workspace.id}`)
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
        await expect(
          dialog.getByText("To leave, make someone else the Owner first."),
        ).toBeVisible();
        await expect(dialog.getByText(/isn’t available yet/i)).toHaveCount(0);
        await expect(dialog.getByRole("button", { name: "Delete Workspace…" })).toBeVisible();
        if (reviewOut) {
          mkdirSync(reviewOut, { recursive: true });
          await page.screenshot({ path: join(reviewOut, "workspace-general-owner.png") });
        }

        const name = dialog.getByRole("textbox", { name: "Workspace name" });
        await name.fill("Billing");
        await name.press("Enter");
        await expect(
          page.getByRole("dialog", { name: "Workspace settings: Billing" }),
        ).toBeVisible();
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
        const elsewhere = await api(service, owner.sessionToken, `/v1/workspaces/${workspace.id}`, {
          method: "PUT",
          body: { name: "Changed elsewhere", key: "PMT", color: "tile-3", version: latest.version },
        });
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
        const workspace = await post({ name: "Payments", key: "PAY", color: "tile-2" });
        await post({ name: "Platform", key: "PLT", color: "tile-1" });
        const launch = await post({ name: "Launch", key: "LCH", color: "tile-3" });
        await addWorkspaceMember(d1, workspace.id, member, { invitedBy: owner });
        // Launch was deleted six and a half days ago, so it is in its last restorable day.
        const removed = await api(service, owner.sessionToken, `/v1/workspaces/${launch.id}`, {
          method: "DELETE",
          body: { version: launch.version },
        });
        expect(removed.status).toBe(200);
        await d1
          .prepare("UPDATE workspaces SET deleted_at = ? WHERE id = ?")
          .bind(Date.now() - 6.5 * 24 * 60 * 60 * 1000, launch.id)
          .run();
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

  test("a Member reads General without edit controls", async ({ page }) => {
    await withWorkbench(
      "workspace-general-member",
      async ({ service, open }) => {
        const d1 = await service.d1();
        const owner = await createTestAccount(d1, { name: "Owner", email: "owner@example.com" });
        const member = await createTestAccount(d1, { name: "Ada", email: "ada@example.com" });
        const created = await api(service, owner.sessionToken, "/v1/workspaces", {
          method: "POST",
          body: { name: "Payments", key: "PAY", color: "tile-1" },
        });
        const workspace = (await created.json()) as { id: string };
        await addWorkspaceMember(d1, workspace.id, member, { invitedBy: owner });

        await open(member.sessionToken);
        await page.getByRole("button", { name: "Payments, switch Workspace" }).click();
        await page.getByRole("menuitem", { name: "Workspace settings" }).click();
        const dialog = page.getByRole("dialog", { name: "Workspace settings: Payments" });
        await expect(
          dialog.getByText(
            "Only Workspace Owners can change the name, key, and color, or delete the Workspace.",
          ),
        ).toBeVisible();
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
          body: { name: "Payments", key: "PAY", color: "tile-1" },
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
    browser,
    page,
  }) => {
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
      const created = await api(service, owner.sessionToken, "/v1/workspaces", {
        method: "POST",
        body: { name: "Payments", key: "PAY", color: "tile-1" },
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
      await expect(
        memberPage.getByRole("heading", { name: "No Tasks in Payments yet" }),
      ).toBeVisible();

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
      await noAccess.getByRole("button", { name: "Go to Inbox" }).click();
      await expect(memberPage).not.toHaveURL(/[?&]workspaces=/);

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
        memberPage.getByRole("heading", { name: "Create your first Workspace" }),
      ).toBeVisible();
      const samAfter = await api(service, sam.sessionToken, `/v1/workspaces/${workspace.id}`);
      expect(samAfter.status).toBe(404);
    } finally {
      await memberContext?.close();
      await localEnv?.dispose();
      await disposeService?.();
      await core.stop();
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("Owner invites by email, invitee previews and joins via /join, and both see each other in Members", async ({
    browser,
    page,
  }) => {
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
      const created = await api(service, owner.sessionToken, "/v1/workspaces", {
        method: "POST",
        body: { name: "Payments", key: "PAY", color: "tile-1" },
      });
      expect(created.ok).toBe(true);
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
      await d1
        .prepare("UPDATE workspace_invitations SET expires_at = ? WHERE email = ?")
        .bind(Date.now() + 18 * 60 * 60 * 1000, "tomas@example.com")
        .run();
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
      await expect(
        inviteePage.getByRole("button", { name: "Join as alex@gmail.com" }),
      ).toBeVisible();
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
      await expect(
        inviteePage.getByRole("heading", { name: "No Tasks in Payments yet" }),
      ).toBeVisible({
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
      await d1
        .prepare(
          "UPDATE workspace_invitations SET expires_at = ? WHERE email = ? AND status = 'pending'",
        )
        .bind(Date.now() - 1_000, "tomas@example.com")
        .run();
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
        body: JSON.stringify({ name: "Payments", key: "PAY", color: "tile-1" }),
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
        body: JSON.stringify({ name: "Platform", key: "PLT", color: "tile-2" }),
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

// Account-level Workspace Inbox items and informational notifications (ADR-0052, SIGO-586, board DeskInboxWorkspaceItems):
// Invitee sees verified-email invitations in Inbox `Needs you`, clicks Join to enter the Workspace and appear in Members,
// inviter sees `<name> joined <Workspace>` in `Done` (clears on read), removed member sees `You were removed from <Workspace>`
// in `Done` (clears on read), and Decline resolves silently without notifying the inviter.
test.describe("Workspaces: Inbox items and notifications", () => {
  test.setTimeout(90_000);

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

  test("invitee joins from Inbox Needs you, appears in Members, and informational notifications clear on read", async ({
    page,
    browser,
  }) => {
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

      const created = await api(service, owner.sessionToken, "/v1/workspaces", {
        method: "POST",
        body: { name: "Payments", key: "PAY", color: "tile-1" },
      });
      expect(created.ok).toBe(true);
      const { id: workspaceId } = (await created.json()) as { id: string };

      // Owner invites Mei (will Join from Inbox) and Alex (will Decline from Inbox).
      const invited = await api(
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

      // Invitee (Mei) opens the workbench and sees the invitation in Inbox `Needs you`.
      inviteeContext = await browser.newContext(
        reviewOut ? { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 } : undefined,
      );
      const inviteePage = await inviteeContext.newPage();
      await localEnv.signIn(inviteePage);
      await signInAs(inviteePage, service, mei.sessionToken);
      await inviteePage.goto(workbenchUrl, { waitUntil: "domcontentloaded" });

      const inviteeSidebar = inviteePage.getByRole("complementary", { name: "Sidebar" });
      const inviteRow = inviteeSidebar.getByRole("article", {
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

      // Owner opens workbench and sees `Mei joined Payments` in Inbox `Done`; clicking it clears it.
      await localEnv.signIn(page);
      await signInAs(page, service, owner.sessionToken);
      await page.goto(workbenchUrl, { waitUntil: "domcontentloaded" });
      const ownerSidebar = page.getByRole("complementary", { name: "Sidebar" });
      const joinedRow = ownerSidebar.getByRole("article", { name: "Mei joined Payments" });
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

      // Owner removes Mei -> Mei refocuses window and sees `You were removed from Payments` in Inbox `Done`.
      const removed = await api(
        service,
        owner.sessionToken,
        `/v1/workspaces/${workspaceId}/members/${mei.accountId}`,
        { method: "DELETE", body: {} },
      );
      expect(removed.ok).toBe(true);

      await inviteePage.bringToFront();
      await inviteePage.evaluate(() => window.dispatchEvent(new Event("focus")));
      const removedRow = inviteeSidebar.getByRole("article", {
        name: "You were removed from Payments",
      });
      await expect(removedRow).toBeVisible();
      await removedRow.getByRole("button", { name: /You were removed from Payments/ }).click();
      await expect(removedRow).toBeHidden();

      // Reload confirms the read state persisted on the Service.
      await inviteePage.reload({ waitUntil: "domcontentloaded" });
      await expect(
        inviteeSidebar.getByRole("article", { name: "You were removed from Payments" }),
      ).toHaveCount(0);

      // Alex declines silently from Inbox -> disappears and writes no notification for Leen.
      await signInAs(inviteePage, service, alex.sessionToken);
      await inviteePage.goto(workbenchUrl, { waitUntil: "domcontentloaded" });
      const alexInvite = inviteeSidebar.getByRole("article", {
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
      await expect(ownerSidebar.locator('[data-slot="inbox-workspace-notification"]')).toHaveCount(
        0,
      );
    } finally {
      await inviteeContext?.close();
      await localEnv?.dispose();
      await disposeService?.();
      await core.stop();
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("non-member opens Task link, requests access, Owner approves in Inbox, and requester opens the Workspace", async ({
    page,
    browser,
  }) => {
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

      const created = await api(service, owner.sessionToken, "/v1/workspaces", {
        method: "POST",
        body: { name: "Payments", key: "PAY", color: "tile-1" },
      });
      expect(created.ok).toBe(true);
      const { id: workspaceId } = (await created.json()) as { id: string };

      const serviceParam = encodeURIComponent(service.origin.origin);
      const taskLinkUrl = `${localEnv.href}?service=${serviceParam}&workspaces=${encodeURIComponent(workspaceId)}&task=PAY-42`;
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

      // Owner opens workbench -> sees request in Inbox `Needs you`, Share popover `Requests`, and Members `Pending`.
      await localEnv.signIn(page);
      await signInAs(page, service, owner.sessionToken);
      await page.goto(`${workbenchUrl}&workspaces=${encodeURIComponent(workspaceId)}`, {
        waitUntil: "domcontentloaded",
      });

      const ownerSidebar = page.getByRole("complementary", { name: "Sidebar" });
      const inboxRequestRow = ownerSidebar.getByRole("article", {
        name: "Raj Patel asked to join Payments",
      });
      await expect(inboxRequestRow).toBeVisible();
      await expect(inboxRequestRow).toContainText("Helping on checkout retries");
      await expect(inboxRequestRow.getByRole("button", { name: "Role: Member" })).toBeVisible();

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

      // Owner approves Raj directly from Inbox `Needs you`.
      await inboxRequestRow.getByRole("button", { name: "Approve", exact: true }).click();
      await expect(inboxRequestRow).toBeHidden();

      // Requester refocuses/reopens the Task link -> now enters Payments directly and sees Done notification.
      await requesterPage.bringToFront();
      await requesterPage.goto(taskLinkUrl, { waitUntil: "domcontentloaded" });
      await expect(
        requesterPage.getByRole("button", { name: "Payments, switch Workspace" }),
      ).toBeVisible();
      await expect(requesterPage.getByRole("navigation", { name: "Breadcrumb" })).toContainText(
        "PAY-42",
      );

      const requesterSidebar = requesterPage.getByRole("complementary", { name: "Sidebar" });
      const approvedRow = requesterSidebar.getByRole("article", {
        name: "Leen approved your request",
      });
      await expect(approvedRow).toBeVisible();
      await approvedRow.getByRole("button", { name: /Leen approved your request/ }).click();
      await expect(approvedRow).toBeHidden();

      // Second non-member (Nora) opens a revoked `/join/<token>` link -> clicks enabled Request access -> Owner declines -> Nora sees Done notification.
      const noraInviteRes = await api(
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
      const revokeRes = await api(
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

      // Owner declines Nora's request from Inbox -> Nora sees `Leen declined your request` in Done.
      await page.bringToFront();
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      const noraInboxRow = ownerSidebar.getByRole("article", {
        name: "Nora Kim asked to join Payments",
      });
      await expect(noraInboxRow).toBeVisible();
      await noraInboxRow.getByRole("button", { name: "Decline", exact: true }).click();
      await expect(noraInboxRow).toBeHidden();

      await requesterPage.goto(workbenchUrl, { waitUntil: "domcontentloaded" });
      const declinedRow = requesterSidebar.getByRole("article", {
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
  });

  test("Owner initiates ownership transfer, recipient accepts in Inbox, and roles swap", async ({
    browser,
    page,
  }) => {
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

      const created = await api(service, owner.sessionToken, "/v1/workspaces", {
        method: "POST",
        body: { name: "Payments", key: "PAY", color: "tile-1" },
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
      const workspacesUrl = `${workbenchUrl}&workspaces=open`;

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

      // Recipient (Mei) sees the transfer in Inbox `Needs you`, opens it, reviews impact, and accepts.
      recipientContext = await browser.newContext(
        reviewOut ? { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 } : undefined,
      );
      const recipientPage = await recipientContext.newPage();
      await localEnv.signIn(recipientPage);
      await signInAs(recipientPage, service, mei.sessionToken);
      await recipientPage.goto(workbenchUrl, { waitUntil: "domcontentloaded" });

      const recipientSidebar = recipientPage.getByRole("complementary", { name: "Sidebar" });
      const transferRow = recipientSidebar.getByRole("article", {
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

      // Original Owner (Leen) receives the accepted notification in Inbox `Done` and is now a Member.
      await page.bringToFront();
      await page.getByRole("button", { name: "Close Workspace settings" }).click();
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      const ownerSidebar = page.getByRole("complementary", { name: "Sidebar" });
      const acceptedNotif = ownerSidebar.getByRole("article", {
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
  });
});

// Reusable Workspace Invite link (ADR-0052, SIGO-588, boards DeskWorkspaceShare `linkOn`, DeskWorkspaceMembers, WebWorkspaceJoin `source=link`):
// Owner turns on and copies the Invite link in the Share popover -> another account previews signed-out and signed-in,
// joins via `/join/<token>`, and appears in Members `via invite link` -> Owner changes expiry and resets the link with
// confirmation -> old copied link shows `This invite link no longer works` (with `Request access` hidden until SIGO-589).
test.describe("Workspaces: Invite link", () => {
  test.setTimeout(90_000);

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

  test("Owner enables and copies Invite link, another account joins via /join, and reset invalidates the old link", async ({
    browser,
    page,
  }) => {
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
      const created = await api(service, owner.sessionToken, "/v1/workspaces", {
        method: "POST",
        body: { name: "Payments", key: "PAY", color: "tile-1" },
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
  });
});
