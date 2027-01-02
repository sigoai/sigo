import { expect, test, type Page } from "@playwright/test";

import { createWorkspaceHttpClient } from "../../contexts/workspaces/src/client.ts";
import {
  workspaceRecoveryPath,
  workspaceSchema,
  projectLinkReference,
  projectMutationResultSchema,
  projectPinSchema,
} from "../../contexts/workspaces/src/contract.ts";
import { recordDesignShot } from "./design-shot.ts";
import { projectRow, startProjectAcceptance } from "./project-acceptance-fixture.ts";
import { openExplainers } from "./web-shell-page.ts";

const sidebar = (page: Page) => page.getByRole("complementary", { name: "Sidebar" });
const section = (page: Page) => sidebar(page).locator('[data-slot="sidebar-projects"]');
const pinned = (page: Page) =>
  section(page).getByRole("link", { name: "Payments v2", exact: true });
const toggle = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const menu = async (page: Page, name: string) => {
  await page.getByRole("button", { name: "Project actions" }).click();
  await page.getByRole("menuitem", { name, exact: true }).click();
};

test("Project pins follow the account across devices, pages and Project restoration", async ({
  browser,
}) => {
  test.setTimeout(90_000);
  const fixture = await startProjectAcceptance(browser);
  try {
    const { client, workspaceUrl } = fixture;
    const mutate = (type: string, payload: object) =>
      client.mutate({ mutationId: crypto.randomUUID(), type, payload });
    const id = crypto.randomUUID();
    const project = projectMutationResultSchema.parse(
      (
        await mutate("projects.create", {
          id,
          name: "Payments v2",
          icon: "card",
          summary: "All card payments settle through the new ledger",
        })
      ).result,
    ).project;
    await mutate("projects.create", {
      id: crypto.randomUUID(),
      name: "Instant payouts",
      icon: "bolt",
    });
    const [first, second, other, guest] = await Promise.all([
      fixture.openMember(),
      fixture.openMember(),
      fixture.openOwner(),
      fixture.openGuest(),
    ]);
    const row = projectRow(first, project.name);
    await expect(row).toBeVisible();
    await expect(projectRow(second, project.name)).toBeVisible();
    await expect(projectRow(other, project.name)).toBeVisible();
    await expect(projectRow(guest, project.name)).toBeVisible();
    await expect(section(first)).toHaveCount(0);
    await expect(toggle(guest, "Pin to sidebar")).toHaveCount(0);
    await row.getByRole("link").focus();
    await first.keyboard.press("Tab");
    await expect(row.getByRole("button", { name: "Pin to sidebar" })).toBeFocused();
    await row.hover();
    await row.getByRole("button", { name: "Pin to sidebar" }).click();
    await expect(pinned(first)).toBeVisible();
    await expect(pinned(second)).toBeVisible();
    await expect(section(second).getByRole("link")).toHaveCount(1);
    await expect(section(second).getByRole("button")).toHaveCount(1);
    await expect(section(other)).toHaveCount(0);
    await expect(section(guest)).toHaveCount(0);
    await rowMenu(first);

    await pinned(second).click();
    await expect(second.getByRole("heading", { name: project.name, exact: true })).toBeVisible();
    await expect(second.getByRole("tab", { name: "Projects", exact: true })).toBeVisible();
    await expect(toggle(second, "Unpin")).toHaveAttribute("aria-pressed", "true");
    await expect(pinned(second)).toHaveAttribute("aria-current", "page");
    await toggle(second, "Unpin").click();
    await expect(section(first)).toHaveCount(0);
    await expect(section(second)).toHaveCount(0);
    await menu(second, "Pin to sidebar");
    await expect(pinned(first)).toBeVisible();

    await mutate("projects.delete", { id });
    await expect(section(first)).toHaveCount(0);
    await expect(section(second)).toHaveCount(0);
    await mutate("projects.restore", { id });
    await expect(pinned(first)).toBeVisible();
    await expect(pinned(second)).toBeVisible();
    await second.goto(workspaceUrl(second.url(), projectLinkReference(project)));
    await expect(toggle(second, "Unpin")).toBeVisible();
    await menu(second, "Unpin");
    await expect(section(first)).toHaveCount(0);
    await toggle(second, "Pin to sidebar").click();
    await expect(pinned(first)).toBeVisible();
    await openExplainers(first);
    await expect(first).toHaveURL(/\/explainers(?:\?|$)/);
    await expect(first.getByRole("tab", { name: "Projects", exact: true })).toHaveCount(0);
    await expect(pinned(first)).toBeVisible();
    await first.reload();
    await expect(pinned(first)).toBeVisible();
    await pinned(first).click();
    await expect(first.getByRole("tab", { name: "Projects", exact: true })).toBeVisible();
    await first.getByRole("link", { name: "All Projects" }).click();
    await row.getByRole("button", { name: "Unpin" }).click();
    await expect(section(first)).toHaveCount(0);
    await expect(section(second)).toHaveCount(0);
    await row.click({ button: "right" });
    await first.getByRole("menuitem", { name: "Pin to sidebar" }).click();
    await expect(pinned(second)).toBeVisible();
    await row.click({ button: "right" });
    await first.getByRole("menuitem", { name: "Unpin" }).click();
    await expect(section(second)).toHaveCount(0);
  } finally {
    await fixture.dispose();
  }
});

async function rowMenu(page: Page) {
  const other = projectRow(page, "Instant payouts");
  await other.click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "Open" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Copy link" })).toBeVisible();
  const item = page.getByRole("menuitem", { name: "Pin to sidebar" });
  await item.hover();
  for (const theme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: theme });
    await expect(page.locator("html")).toHaveClass(
      theme === "dark" ? /\bdark\b/ : /^(?!.*\bdark\b)/,
    );
    await recordDesignShot(page, {
      board: "DeskProjectList",
      state: { platform: "desktop", state: "rowMenu", width: "wide" },
      theme,
    });
  }
  await page.emulateMedia({ colorScheme: "light" });
  await page.keyboard.press("Escape");
}

test("The sidebar finds pins from each Workspace without opening the other Workspace", async ({
  browser,
}) => {
  test.setTimeout(90_000);
  const fixture = await startProjectAcceptance(browser);
  try {
    const { service, member, client } = fixture;
    const created = await service.fetch("/v1/workspaces", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${member.sessionToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        name: "Billing",
        key: "BIL",
        address: "billing-team",
        color: "tile-1",
      }),
    });
    expect(created.status).toBe(201);
    const other = workspaceSchema.parse(await created.json());
    const remote = createWorkspaceHttpClient({
      workspaceId: other.id,
      serviceOrigin: service.origin.origin,
      getToken: () => member.sessionToken,
    });
    const id = crypto.randomUUID();
    await remote.mutate({
      mutationId: crypto.randomUUID(),
      type: "projects.create",
      payload: { id, name: "Invoices" },
    });
    await remote.mutate({
      mutationId: crypto.randomUUID(),
      type: "projects.setPinned",
      payload: { projectId: id, pinned: true },
    });
    const payments = crypto.randomUUID();
    await client.mutate({
      mutationId: crypto.randomUUID(),
      type: "projects.create",
      payload: { id: payments, name: "Payments v2" },
    });
    const page = await fixture.openMember();
    const row = projectRow(page, "Payments v2");
    await row.hover();
    await row.getByRole("button", { name: "Pin to sidebar" }).click();
    await expect(section(page).getByRole("link")).toHaveCount(2);
    const invoices = section(page).getByRole("link", { name: /Invoices/ });
    await expect(invoices).toContainText("Billing");
    await invoices.click();
    await expect(page.getByRole("heading", { name: "Invoices", exact: true })).toBeVisible();
    await expect(page.getByRole("tab", { name: "Projects", exact: true })).toBeVisible();
    await expect(section(page).getByRole("link", { name: /Payments v2/ })).toBeVisible();
    const memberClient = createWorkspaceHttpClient({
      workspaceId: fixture.workspace.id,
      serviceOrigin: service.origin.origin,
      getToken: () => member.sessionToken,
    });
    const pins = async () => {
      const snapshot = await memberClient.pull({ sinceSeq: 0 });
      if (snapshot.mode !== "snapshot") throw new Error("Expected a Workspace snapshot.");
      return (
        snapshot.collections.find(({ collection }) => collection === "project_pins")?.items ?? []
      ).map((item) => projectPinSchema.parse(item).projectId);
    };
    await expect.poll(pins).toEqual([payments]);
    const first = section(page).getByRole("link", { name: /Payments v2/ });
    // The Workspace opens while the access check is still in flight. Disconnect after it answers.
    const checked = page.waitForResponse(
      new URL(workspaceRecoveryPath(fixture.workspace.id), service.origin).href,
    );
    await first.click();
    expect((await checked).ok()).toBe(true);
    await expect(toggle(page, "Unpin")).toBeVisible();
    await page.context().setOffline(true);
    const offline = page.locator('[data-slot="workspace-offline-status"]');
    await expect(offline).toContainText("Offline");
    await toggle(page, "Unpin").click();
    await expect(offline).toContainText("1 change pending");
    await invoices.click();
    await expect(page.getByRole("heading", { name: "Invoices", exact: true })).toBeVisible();
    await expect(first).toHaveCount(0);
    await page.goBack();
    await expect(toggle(page, "Pin to sidebar")).toBeEnabled();
    await toggle(page, "Pin to sidebar").click();
    await expect(offline).toContainText("2 changes pending");
    await expect(toggle(page, "Unpin")).toBeEnabled();
    await invoices.click();
    await expect(page.getByRole("heading", { name: "Invoices", exact: true })).toBeVisible();
    await expect(first).toBeVisible();
    await first.click();
    await expect(toggle(page, "Unpin")).toBeEnabled();
    await page.context().setOffline(false);
    await expect(offline).toHaveCount(0);
    await expect.poll(pins).toEqual([payments]);
    await expect(first).toBeVisible();
    const otherAccount = await fixture.openOwner();
    await expect(projectRow(otherAccount, "Payments v2")).toBeVisible();
    await expect(section(otherAccount)).toHaveCount(0);
  } finally {
    await fixture.dispose();
  }
});
