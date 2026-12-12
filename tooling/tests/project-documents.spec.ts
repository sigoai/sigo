import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";
import { z } from "zod";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import { fakeGitHub } from "../../apps/server/test/fake-github.ts";
import { addWorkspaceMember } from "../../apps/server/test/workspaces.ts";
import { createWorkspaceHttpClient } from "../../contexts/workspaces/src/client.ts";
import {
  CREATE_DOCUMENT_MUTATION,
  CREATE_PROJECT_MUTATION,
  projectLinkReference,
  workspaceProjectSchema,
  workspaceSchema,
} from "../../contexts/workspaces/src/contract.ts";
import { signInAs, startAccountSite, startLocalService } from "./account-fixture.ts";
import { startCore } from "./core-fixture.ts";
import { recordDesignShot } from "./design-shot.ts";
import { launchDesktop, signInDesktop } from "./desktop-fixture.ts";
import { startLocalEnvironment } from "./local-environment.ts";

test.use({
  viewport: { width: 1440, height: 900 },
  deviceScaleFactor: process.env.SIGO_DESIGN_SHOTS ? 2 : 1,
});

async function openDocuments(page: Page) {
  await page
    .getByRole("tablist", { name: "Project tabs" })
    .getByRole("tab", { name: /^Documents/ })
    .click();
}

async function newDocument(page: Page, title: string) {
  await page.getByRole("button", { name: "New Document", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "New Document" });
  await dialog.getByRole("textbox", { name: "Document title" }).fill(title);
  await dialog.getByRole("button", { name: "Create Document" }).click();
  await expect(page.getByRole("link", { name: new RegExp(title) })).toBeVisible();
}

async function addExisting(page: Page, title: string, source?: string) {
  await page.getByRole("button", { name: "Add existing..." }).click();
  const dialog = page.getByRole("dialog", { name: "Add existing Document" });
  const picker = dialog.getByRole("combobox", { name: "Document" });
  await expect(picker.getByRole("option", { name: /3DS2 challenge flow/ })).toHaveCount(0);
  await picker.selectOption({ label: source ? `${title} (${source})` : title });
  await dialog.getByRole("button", { name: "Add Document" }).click();
  await expect(page.getByRole("link", { name: new RegExp(title) })).toBeVisible();
}

async function capture(page: Page, platform: "web" | "desktop") {
  const viewport = page.viewportSize();
  for (const width of ["wide", "narrow"] as const) {
    await page.setViewportSize({ width: width === "wide" ? 1440 : 1100, height: 900 });
    for (const theme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: theme });
      await recordDesignShot(page, {
        board: "DeskProjectDetail",
        state: { platform, state: "documents", width },
        theme,
      });
    }
  }
  if (viewport) await page.setViewportSize(viewport);
}

test("Project Documents can be created, moved with descendants, and opened", async ({
  browser,
  page,
}) => {
  test.setTimeout(90_000);
  const root = mkdtempSync("/tmp/sigo-project-docs-");
  const core = await startCore(join(root, "core"), "project-documents");
  let local: Awaited<ReturnType<typeof startLocalEnvironment>> | undefined;
  let accountService: Awaited<ReturnType<typeof startLocalService>>["service"] | undefined;
  let guestPage: Page | undefined;
  try {
    local = await startLocalEnvironment({ root, coreSocket: core.socketPath });
    const { service } = await startLocalService({ webOrigin: local.origin });
    accountService = service;
    const d1 = await service.d1();
    const owner = await createTestAccount(d1, { name: "Leen" });
    const guest = await createTestAccount(d1, { name: "Mei" });
    const response = await service.fetch("/v1/workspaces", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${owner.sessionToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ name: "Payments", key: "PAY", color: "tile-1" }),
    });
    expect(response.status).toBe(201);
    const workspace = workspaceSchema.parse(await response.json());
    await addWorkspaceMember(d1, workspace.id, guest, { role: "guest", invitedBy: owner });
    const client = createWorkspaceHttpClient({
      serviceOrigin: service.origin.origin,
      workspaceId: workspace.id,
      getToken: () => owner.sessionToken,
    });
    async function createProject(name: string, summary: string) {
      const { result } = await client.mutate({
        type: CREATE_PROJECT_MUTATION,
        mutationId: crypto.randomUUID(),
        payload: { id: crypto.randomUUID(), name, summary },
      });
      return z.object({ project: workspaceProjectSchema }).parse(result).project;
    }
    const payments = await createProject(
      "Payments v2",
      "Move card checkout to the new ledger and 3DS2",
    );
    const followup = await createProject("Next release", "");
    const rootId = crypto.randomUUID();
    const childId = crypto.randomUUID();
    const grandchildId = crypto.randomUUID();
    for (const payload of [
      { id: rootId, title: "Rollout plan" },
      { id: childId, title: "Ledger posting rules", parentId: rootId },
      { id: grandchildId, title: "3DS2 challenge flow", parentId: childId },
    ]) {
      await client.mutate({
        type: CREATE_DOCUMENT_MUTATION,
        mutationId: crypto.randomUUID(),
        payload,
      });
    }

    await local.signIn(page);
    await signInAs(page, service, owner.sessionToken);
    function projectUrl(project: typeof payments) {
      const url = new URL(local!.href);
      url.searchParams.set("service", service.origin.origin);
      url.searchParams.set("workspaces", workspace.id);
      url.searchParams.set("project", projectLinkReference(project));
      return url;
    }
    const paymentsUrl = projectUrl(payments);
    await page.goto(paymentsUrl.href);
    await openDocuments(page);
    await expect(page.getByText("No Documents in this Project yet.")).toBeVisible();
    await addExisting(page, "Rollout plan");
    const links = page.getByRole("list", { name: "Documents in Payments v2" }).getByRole("link");
    await expect(links).toHaveText([/3DS2 challenge flow/, /Ledger posting rules/, /Rollout plan/]);
    await capture(page, "web");

    await newDocument(page, "Release checklist");
    await expect(links.first()).toContainText("Release checklist");
    await expect
      .poll(async () => (await client.query({ type: "documents.list", payload: null })).result)
      .toEqual(
        expect.arrayContaining([
          expect.objectContaining({ title: "Release checklist", projectId: payments.id }),
        ]),
      );

    await page.goto(projectUrl(followup).href);
    await openDocuments(page);
    await addExisting(page, "Rollout plan", "Payments v2");
    await expect(page.getByRole("link", { name: /3DS2 challenge flow/ })).toBeVisible();
    await page.getByRole("link", { name: /3DS2 challenge flow/ }).click();
    await expect(page).toHaveURL(new RegExp(`page=${grandchildId}`));
    await expect(page.getByRole("heading", { name: "3DS2 challenge flow" })).toBeVisible();

    guestPage = await browser.newPage();
    await local.signIn(guestPage);
    await signInAs(guestPage, service, guest.sessionToken);
    await guestPage.goto(paymentsUrl.href);
    await openDocuments(guestPage);
    await expect(guestPage.getByRole("link", { name: /Release checklist/ })).toBeVisible();
    await expect(guestPage.getByRole("link", { name: /Rollout plan/ })).toHaveCount(0);
    await expect(guestPage.getByRole("button", { name: "New Document" })).toHaveCount(0);
    await expect(guestPage.getByRole("button", { name: "Add existing..." })).toHaveCount(0);
  } finally {
    await guestPage?.close();
    await accountService?.dispose();
    await local?.dispose();
    await core.stop();
    rmSync(root, { recursive: true, force: true });
  }
});

test("Project Documents actions and list in Electron @desktop", async () => {
  test.skip(process.env.SIGO_TEST_DESKTOP !== "1", "Requires an Electron graphical session.");
  test.setTimeout(90_000);
  const root = mkdtempSync("/tmp/sigo-desktop-project-docs-");
  const core = await startCore(join(root, "core"), "desktop-project-documents");
  const github = fakeGitHub();
  let site: Awaited<ReturnType<typeof startAccountSite>> | undefined;
  let app: Awaited<ReturnType<typeof launchDesktop>> | undefined;
  try {
    site = await startAccountSite({ github });
    app = await launchDesktop(root, site.service.origin, { env: { HC_SOCKET: core.socketPath } });
    const page = await app.firstWindow();
    await signInDesktop(app, page, site.service, github);
    await expect(page.getByRole("region", { name: "Account" })).toContainText("Ada Lovelace");
    const href = new URL(page.url());
    href.searchParams.delete("settings");
    href.searchParams.set("workspaces", "open");
    await page.goto(href.href);
    await page.getByRole("button", { name: "New Workspace", exact: true }).click();
    const workspaceDialog = page.getByRole("dialog", { name: "New Workspace" });
    await workspaceDialog.getByRole("textbox", { name: /name/i }).fill("Payments");
    await workspaceDialog.getByRole("button", { name: "Create Workspace" }).click();
    await page.getByRole("tab", { name: "Projects", exact: true }).click();
    await page.getByRole("button", { name: "New Project", exact: true }).click();
    const projectDialog = page.getByRole("dialog", { name: "New Project" });
    await projectDialog.getByRole("textbox", { name: "Project name" }).fill("Payments v2");
    await projectDialog
      .getByRole("textbox", { name: "Summary" })
      .fill("Move card checkout to the new ledger and 3DS2");
    await projectDialog.getByRole("button", { name: "Create Project" }).click();

    await openDocuments(page);
    await expect(page.getByRole("button", { name: "Add existing..." })).toBeVisible();
    for (const title of ["Rollout plan", "Ledger posting rules", "3DS2 challenge flow"]) {
      await newDocument(page, title);
    }
    await capture(page, "desktop");
  } finally {
    await app?.close();
    await site?.dispose();
    await core.stop();
    rmSync(root, { recursive: true, force: true });
  }
});
