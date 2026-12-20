import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import { createTestAccount, type TestAccount } from "../../apps/server/test/accounts.ts";
import type { TestService } from "../../apps/server/test/service.ts";
import { addWorkspaceMember } from "../../apps/server/test/workspaces.ts";
import { CREATE_DOCUMENT_MUTATION } from "../../contexts/documents/src/contract.ts";
import {
  CREATE_PROJECT_MUTATION,
  workspaceSyncRpcBasePath,
} from "../../contexts/workspaces/src/contract.ts";
import { signInAs, startLocalService } from "./account-fixture.ts";
import { startCore } from "./core-fixture.ts";
import { startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";

// The remaining Palette item kinds (SIGO-739, ADR-0065): Workspace content (Workspaces, Projects, Document titles) from
// the cached Workspace list and the open Workspace's replica, computers, and settings pages. Each row carries its kind
// label (decision 0130), Enter opens it in the right place, and a Workspace the account leaves drops out of Results.
// Expected rows come from Workspaces, Projects, and Documents written through the real service, not from the Web bundle.

const OPEN_PALETTE = process.platform === "darwin" ? "Meta+k" : "Control+Shift+K";

async function createWorkspace(
  service: TestService,
  owner: TestAccount,
  name: string,
  key: string,
) {
  const created = await service.fetch("/v1/workspaces", {
    method: "POST",
    headers: { Authorization: `Bearer ${owner.sessionToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ name, key, color: "tile-1" }),
  });
  expect(created.status).toBe(201);
  return (await created.json()) as { id: string };
}

async function mutate(
  service: TestService,
  owner: TestAccount,
  workspaceId: string,
  type: string,
  payload: object,
) {
  const response = await service.fetch(`${workspaceSyncRpcBasePath(workspaceId)}/mutate`, {
    method: "POST",
    headers: { Authorization: `Bearer ${owner.sessionToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ json: { mutationId: crypto.randomUUID(), type, payload } }),
  });
  expect(response.status, await response.clone().text()).toBe(200);
}

const paletteOf = (page: Page) => page.getByRole("dialog", { name: "Command palette" });
const row = (page: Page, kind: string, text: string) =>
  paletteOf(page).locator(`[data-kind="${kind}"]`, { hasText: text });

test.describe("Command palette: remaining item kinds (SIGO-739)", () => {
  test.setTimeout(150_000);
  test.use({ viewport: { width: 1440, height: 900 } });

  test("finds and opens Workspace content, computers, and settings pages, and drops a Workspace the account left", async ({
    page,
  }) => {
    const root = mkdtempSync("/tmp/sigo-palette-more-items-");
    const core = await startCore(join(root, "core"), "palette-more-items");
    let localEnv: LocalEnvironment | undefined;
    let disposeService: (() => Promise<void>) | undefined;
    try {
      localEnv = await startLocalEnvironment({ root, coreSocket: core.socketPath });
      const { service } = await startLocalService({ webOrigin: localEnv.origin });
      disposeService = () => service.dispose();
      const d1 = await service.d1();
      const leen = await createTestAccount(d1, { name: "Leen", email: "leen@example.com" });
      const mei = await createTestAccount(d1, { name: "Mei", email: "mei@example.com" });

      const payments = await createWorkspace(service, leen, "Payments", "PAY");
      const ops = await createWorkspace(service, mei, "Ops", "OPS");
      await addWorkspaceMember(d1, ops.id, leen, { invitedBy: mei });
      const runbooks = crypto.randomUUID();
      const refund = crypto.randomUUID();
      const checkout = crypto.randomUUID();
      await mutate(service, leen, payments.id, CREATE_DOCUMENT_MUTATION, {
        id: runbooks,
        title: "Runbooks",
      });
      await mutate(service, leen, payments.id, CREATE_DOCUMENT_MUTATION, {
        id: refund,
        title: "Refund outage playbook",
        parentId: runbooks,
      });
      await mutate(service, leen, payments.id, CREATE_PROJECT_MUTATION, {
        id: checkout,
        name: "Checkout overhaul",
        status: "in_progress",
      });

      await localEnv.signIn(page);
      await signInAs(page, service, leen.sessionToken);
      await page.goto(
        `${localEnv.href}?service=${encodeURIComponent(service.origin.origin)}&workspaces=${encodeURIComponent(payments.id)}`,
        { waitUntil: "domcontentloaded" },
      );
      await expect(page.getByRole("button", { name: "Payments, switch Workspace" })).toBeVisible({
        timeout: 15_000,
      });

      // A Document title of the open Workspace: kind label `Document`, subtitle Workspace and parent Document.
      await page.keyboard.press(OPEN_PALETTE);
      const palette = paletteOf(page);
      await expect(palette).toBeVisible();
      const search = palette.getByRole("combobox");
      await search.fill("refund outage");
      const document = row(page, "document", "Refund outage playbook");
      await expect(document).toBeVisible({ timeout: 15_000 });
      await expect(document.locator('[data-slot="palette-kind"]')).toHaveText("Document");
      await expect(document.locator('[data-slot="palette-subtitle"]')).toHaveText(
        "Payments · Runbooks",
      );
      await expect(palette.locator('[cmdk-item][aria-selected="true"]')).toContainText(
        "Refund outage playbook",
      );
      await search.press("Enter");
      await expect(palette).toBeHidden();
      const refundShortId = refund.replaceAll("-", "").slice(-12);
      await expect(page).toHaveURL(
        (url) => url.searchParams.get("document") === `refund-outage-playbook-${refundShortId}`,
      );
      await expect(page.getByRole("textbox", { name: "Document title" })).toHaveText(
        "Refund outage playbook",
        { timeout: 15_000 },
      );

      // A Project: subtitle Workspace and status; Enter opens its overview.
      await page.keyboard.press(OPEN_PALETTE);
      await search.fill("checkout overhaul");
      const project = row(page, "project", "Checkout overhaul");
      await expect(project).toBeVisible();
      await expect(project.locator('[data-slot="palette-kind"]')).toHaveText("Project");
      await expect(project.locator('[data-slot="palette-subtitle"]')).toHaveText(
        "Payments · In progress",
      );
      await search.press("Enter");
      const shortId = checkout.replaceAll("-", "").slice(0, 12);
      await expect(page).toHaveURL(
        (url) => url.searchParams.get("project") === `checkout-overhaul-${shortId}`,
      );
      await expect(page.getByRole("heading", { name: "Checkout overhaul" })).toBeVisible({
        timeout: 15_000,
      });

      // A Workspace from the cached list: key and role; Enter switches the Workspaces view to it.
      await page.keyboard.press(OPEN_PALETTE);
      await search.fill("ops");
      const opsRow = row(page, "workspace", "Ops");
      await expect(opsRow).toBeVisible();
      await expect(opsRow.locator('[data-slot="palette-subtitle"]')).toHaveText("OPS · Member");
      await opsRow.click();
      await expect(palette).toBeHidden();
      await expect(page.getByRole("button", { name: "Ops, switch Workspace" })).toBeVisible({
        timeout: 15_000,
      });

      // This computer is a computer item; Enter narrows the sidebar to it (the computer filter).
      const sidebar = page.getByRole("complementary", { name: "Sidebar" });
      const filter = sidebar.getByRole("button", { name: "Filter by computer" });
      await expect(filter).toHaveAttribute("title", "All computers");
      await page.keyboard.press(OPEN_PALETTE);
      await search.fill("this computer");
      const computer = paletteOf(page).locator('[data-kind="computer"]', {
        has: page.locator('[data-slot="palette-subtitle"]', { hasText: "This computer" }),
      });
      await expect(computer).toHaveCount(1);
      await expect(computer.locator('[data-slot="palette-kind"]')).toHaveText("Computer");
      const computerName =
        (await computer.locator('[data-slot="palette-title"]').textContent()) ?? "";
      expect(computerName).not.toBe("");
      await computer.click();
      await expect(palette).toBeHidden();
      await expect(filter).not.toHaveAttribute("title", "All computers");
      await expect(sidebar.getByText(computerName, { exact: true }).first()).toBeVisible();

      await page.keyboard.press(OPEN_PALETTE);

      // A settings page: kind label `Settings`; Enter opens Settings on that section.
      await search.fill("shortcuts");
      const shortcuts = row(page, "settings-page", "Shortcuts");
      await expect(shortcuts).toBeVisible();
      await expect(shortcuts.locator('[data-slot="palette-kind"]')).toHaveText("Settings");
      await shortcuts.click();
      await expect(palette).toBeHidden();
      await expect(page).toHaveURL(/settings=keyboard/);
      const settings = page.getByRole("dialog", { name: "Settings" });
      await expect(
        settings.getByRole("heading", { name: "Shortcuts", exact: true }).first(),
      ).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(settings).toBeHidden();

      // Leaving Ops removes its Workspace row once the Workspace list refreshes.
      const removed = await service.fetch(`/v1/workspaces/${ops.id}/members/${leen.accountId}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${mei.sessionToken}` },
      });
      expect(removed.status).toBe(200);
      await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
      await page.keyboard.press(OPEN_PALETTE);
      await search.fill("ops");
      await expect(opsRow).toHaveCount(0, { timeout: 15_000 });
    } finally {
      await localEnv?.dispose();
      await disposeService?.();
      await core.stop();
      rmSync(root, { recursive: true, force: true });
    }
  });
});
