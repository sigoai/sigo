import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import { fakeGitHub } from "../../apps/server/test/fake-github.ts";
import { addWorkspaceMember } from "../../apps/server/test/workspaces.ts";
import { CREATE_TASK_MUTATION } from "../../contexts/tasks/src/contract.ts";
import { createWorkspaceHttpClient } from "../../contexts/workspaces/src/client.ts";
import {
  CREATE_PROJECT_MUTATION,
  workspaceSchema,
  workspaceProjectSchema,
} from "../../contexts/workspaces/src/contract.ts";
import { signInAs, startAccountSite, startLocalService } from "./account-fixture.ts";
import { startCore } from "./core-fixture.ts";
import { recordDesignShot } from "./design-shot.ts";
import { launchDesktop, signInDesktop } from "./desktop-fixture.ts";
import { startLocalEnvironment } from "./local-environment.ts";

const MOD = process.platform === "darwin" ? "Meta" : "Control";
const platform = "web";
const theme = "light";
test.use({
  viewport: { width: 1440, height: 900 },
  deviceScaleFactor: process.env.SIGO_DESIGN_SHOTS ? 2 : 1,
});

function projectName(page: Page, name: string) {
  return page.getByRole("button", { name: `Edit Project name: ${name}`, exact: true });
}

async function editProjectName(page: Page, from: string, to: string) {
  await projectName(page, from).click();
  const field = page.getByRole("textbox", { name: "Project name", exact: true });
  await field.fill(to);
  const started = Date.now();
  await field.press("Enter");
  return started;
}

async function shot(page: Page, board: string, state: Record<string, string>) {
  await recordDesignShot(page, { board, state: { ...state, platform }, theme });
}

async function projectBarShot(page: Page, primary: boolean, guest: boolean) {
  await recordDesignShot(page.locator('[data-slot="workspace-top-bar"]'), {
    board: "DeskWorkspaceBar",
    state: {
      platform,
      tab: "projects",
      menu: "closed",
      workspace: "payments",
      primary: String(primary),
      offline: "false",
      guest: String(guest),
    },
    theme,
  });
}

test("Projects list, dialog, detail, search, clipboard, live replica, and Guest rollback", async ({
  browser,
  page,
}) => {
  test.setTimeout(110_000);
  const root = mkdtempSync("/tmp/sigo-projects-");
  const core = await startCore(join(root, "core"), "workspace-projects");
  let local: Awaited<ReturnType<typeof startLocalEnvironment>> | undefined;
  let projectService: Awaited<ReturnType<typeof startLocalService>>["service"] | undefined;
  let memberContext: Awaited<ReturnType<typeof browser.newContext>> | undefined;
  try {
    local = await startLocalEnvironment({ root, coreSocket: core.socketPath });
    const { service } = await startLocalService({ webOrigin: local.origin });
    projectService = service;
    memberContext = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: process.env.SIGO_DESIGN_SHOTS ? 2 : 1,
    });
    await page.emulateMedia({ colorScheme: theme });
    const d1 = await service.d1();
    const owner = await createTestAccount(d1, { name: "Leen" });
    const member = await createTestAccount(d1, { name: "Mei" });
    const outsider = await createTestAccount(d1, { name: "Sam Guest" });
    const ownerHeaders = {
      Authorization: `Bearer ${owner.sessionToken}`,
      "Content-Type": "application/json",
    };
    const response = await service.fetch("/v1/workspaces", {
      method: "POST",
      headers: ownerHeaders,
      body: JSON.stringify({ name: "Payments", key: "PAY", color: "tile-1" }),
    });
    expect(response.status).toBe(201);
    const workspace = workspaceSchema.parse(await response.json());
    await addWorkspaceMember(d1, workspace.id, member, { invitedBy: owner });
    await addWorkspaceMember(d1, workspace.id, outsider, { role: "guest" });
    const memberPage = await memberContext.newPage();
    await memberPage.emulateMedia({ colorScheme: theme });

    const initialUrl = new URL(local.href);
    initialUrl.searchParams.set("service", service.origin.origin);
    for (const [target, token] of [
      [page, owner.sessionToken],
      [memberPage, member.sessionToken],
    ] as const) {
      await local.signIn(target);
      await signInAs(target, service, token);
      await target.goto(initialUrl.href);
    }
    const ownerWorkbench = new URL(page.url());
    await page.evaluate(() => Reflect.set(window, "projectTestWorkbenchMarker", true));
    const projectsUrl = new URL(ownerWorkbench);
    projectsUrl.searchParams.set("workspaces", workspace.id);
    const openWorkspaces = page.getByRole("link", { name: "Workspaces", exact: true });
    if (await openWorkspaces.isVisible()) {
      await openWorkspaces.click();
    } else {
      await page.goto(projectsUrl.href);
      await page.evaluate(() => Reflect.set(window, "projectTestWorkbenchMarker", true));
    }
    await page.getByRole("tab", { name: "Projects", exact: true }).click();
    await expect(page).toHaveURL(/tab=projects/);
    await expect(page.getByRole("heading", { name: "No Projects in Payments yet" })).toBeVisible();
    await shot(page, "DeskProjectList", { state: "empty" });
    await page.getByRole("button", { name: "New Project" }).click();
    const dialog = page.getByRole("dialog", { name: "New Project", exact: true });
    await expect(dialog.getByRole("textbox", { name: "Project name" })).toBeFocused();
    await expect(dialog.getByRole("button", { name: "Status: Planned" })).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Lead: Leen" })).toBeVisible();
    await shot(page, "DeskNewProject", { state: "default" });
    await dialog.getByRole("button", { name: "Project icon and color" }).click();
    await shot(page, "DeskNewProject", { state: "appearance-picker" });
    await page.getByRole("button", { name: "Card", exact: true }).click();
    await page.getByRole("radio", { name: "Color 3" }).click();
    await page.keyboard.press("Escape");
    await dialog.getByRole("button", { name: "Lead: Leen" }).click();
    await expect(page.getByRole("menuitem", { name: "Mei", exact: true })).toBeVisible();
    await expect(page.getByRole("menuitem", { name: "Sam Guest" })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await dialog.getByRole("textbox", { name: "Project name" }).fill("Payments v2");
    await dialog.getByRole("textbox", { name: "Summary" }).fill("Move checkout to the new ledger");
    const remote = dialog.getByRole("textbox", { name: "Repository remote" });
    await remote.fill("https://github.com/acme/pay.git");
    await remote.press("Enter");
    await remote.fill("git@github.com:acme/ledger.git");
    await remote.press("Enter");
    await dialog.getByRole("button", { name: "Move github.com/acme/ledger up" }).press("Enter");
    await expect(dialog.getByText("Default")).toBeVisible();
    await dialog.getByRole("button", { name: /^Write a brief/ }).click();
    await dialog
      .getByRole("textbox", { name: "Brief", exact: true })
      .fill("Every card payment settles through the new ledger.");
    await shot(page, "DeskNewProject", { state: "filled" });
    await dialog.getByRole("button", { name: "Create Project" }).click();
    await expect(projectName(page, "Payments v2")).toBeVisible();
    await expect(page.getByRole("button", { name: "New Project" })).toHaveCount(0);
    await expect(page.getByRole("tab", { name: "Overview" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    const documentsTab = page
      .getByRole("tablist", { name: "Project tabs" })
      .getByRole("tab", { name: /^Documents/ });
    await documentsTab.click();
    await expect(documentsTab).toHaveAttribute("aria-selected", "true");
    await page.getByRole("tab", { name: /^Tasks \d/ }).click();
    await page.getByRole("tab", { name: "Overview" }).click();
    expect(new URL(page.url()).pathname).toBe(ownerWorkbench.pathname);
    expect(await page.evaluate(() => Reflect.get(window, "projectTestWorkbenchMarker"))).toBe(true);
    const projectUrl = new URL(page.url());
    const legacySlug = projectUrl.searchParams.get("project") ?? "";
    expect(legacySlug).toMatch(/^payments-v2-[a-z0-9]{12}$/);
    await page.bringToFront();
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.getByRole("button", { name: "Project actions" }).click();
    await page.getByRole("menuitem", { name: "Copy link" }).click();
    await expect(
      page.getByRole("status").filter({ hasText: "Copied link to Payments v2" }),
    ).toBeVisible();
    const copied = new URL(await page.evaluate(() => navigator.clipboard.readText()));
    expect(copied.searchParams.get("project")).toBe(legacySlug);
    await projectBarShot(page, false, false);

    const client = createWorkspaceHttpClient({
      workspaceId: workspace.id,
      serviceOrigin: service.origin.origin,
      getToken: () => Promise.resolve(owner.sessionToken),
    });
    const ack = await client.pull({ sinceSeq: 0 });
    expect(ack.mode).toBe("snapshot");
    if (ack.mode !== "snapshot") throw new Error("Expected a Project snapshot.");
    const project = workspaceProjectSchema.parse(
      ack.collections.find(({ collection }) => collection === "projects")?.items[0],
    );
    const projectId = project.id;
    expect(project.repositories).toEqual(["github.com/acme/ledger", "github.com/acme/pay"]);
    expect(project.icon).toBe("card");
    expect(project.color).toBe("tile-3");
    expect(typeof projectId).toBe("string");
    for (const [name, statusId] of [
      ["Complete", "status_accepted"],
      ["Active", "status_planned"],
      ["Canceled", "status_canceled"],
    ] as const) {
      await client.mutate({
        mutationId: crypto.randomUUID(),
        type: CREATE_TASK_MUTATION,
        payload: { id: crypto.randomUUID(), title: name, statusId, projectId },
      });
    }
    await expect(page.getByRole("group", { name: "Project properties" })).toContainText("1 of 2");
    await shot(page, "DeskProjectDetail", { state: "overview", width: "wide" });
    await page.setViewportSize({ width: 1100, height: 900 });
    await shot(page, "DeskProjectDetail", { state: "overview", width: "narrow" });
    await page.setViewportSize({ width: 1440, height: 900 });

    await memberPage.goto(page.url());
    await expect(projectName(memberPage, "Payments v2")).toBeVisible();
    const started = await editProjectName(page, "Payments v2", "Payments refresh");
    await expect(projectName(page, "Payments refresh")).toBeVisible({ timeout: 1000 });
    await expect(projectName(memberPage, "Payments refresh")).toBeVisible({ timeout: 1000 });
    expect(Date.now() - started).toBeLessThanOrEqual(1000);
    await expect(page).toHaveURL(/project=payments-refresh-/);
    await expect(page.getByRole("button", { name: "Undo" })).toBeVisible();
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(projectName(memberPage, "Payments v2")).toBeVisible();
    await page.getByRole("button", { name: "Edit summary" }).click();
    await page
      .getByRole("textbox", { name: "Summary", exact: true })
      .fill("Shared billing migration");
    await page.getByRole("textbox", { name: "Summary", exact: true }).press("Enter");
    await expect(memberPage.getByText("Shared billing migration", { exact: true })).toBeVisible();
    await page.keyboard.press(`${MOD}+z`);
    await expect(
      memberPage.getByText("Move checkout to the new ledger", { exact: true }),
    ).toBeVisible();

    await page.getByRole("button", { name: "Status: Planned" }).click();
    await page.getByRole("menuitemradio", { name: "In progress" }).click();
    await expect(memberPage.getByRole("button", { name: "Status: In progress" })).toBeVisible();
    await page.getByRole("button", { name: "Lead: Leen" }).click();
    await page.getByRole("menuitem", { name: "Mei" }).click();
    await expect(page.getByRole("button", { name: "Lead: Mei" })).toBeVisible();
    await page.getByRole("button", { name: "Target date", exact: true }).click();
    await page.getByRole("button", { name: "Today", exact: true }).click();
    await expect(page.getByRole("button", { name: /^Target date:/ })).toBeVisible();
    await page.getByRole("button", { name: "Edit repositories" }).click();
    await page.getByRole("button", { name: "Move github.com/acme/pay up" }).click();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("button", { name: "Edit repositories" })).toContainText("acme/pay");

    for (const [name, status, date] of [
      ["Instant payouts", "in_progress", "2024-12-05"],
      ["Fraud rules engine", "in_progress", "2040-01-16"],
      ["Multi-currency wallets", "planned", "2040-02-27"],
      ["Invoice PDFs", "planned", null],
      ["Receipt attachments", "backlog", null],
      ["Merchant onboarding", "paused", "2040-03-13"],
      ["Earlier canceled", "canceled", "2024-01-01"],
      ["Later completed", "completed", "2025-01-01"],
    ] as const) {
      await client.mutate({
        mutationId: crypto.randomUUID(),
        type: CREATE_PROJECT_MUTATION,
        payload: { id: crypto.randomUUID(), name, status, targetDate: date },
      });
    }
    await page.getByRole("link", { name: "Projects", exact: true }).click();
    await expect(
      page.getByRole("region", { name: "In progress", exact: true }).getByRole("listitem"),
    ).toHaveCount(3);
    await expect(
      page.getByRole("region", { name: "In progress", exact: true }).getByRole("listitem").first(),
    ).toContainText("Instant payouts");
    await expect(
      page
        .locator('[data-slot="project-row"]')
        .filter({ hasText: "Instant payouts" })
        .locator(".text-danger"),
    ).toHaveText("Dec 5");
    await expect(
      page.getByRole("region", { name: "Planned", exact: true }).getByRole("listitem").last(),
    ).toContainText("Invoice PDFs");
    await expect(page.getByText("Earlier canceled")).toHaveCount(0);
    await shot(page, "DeskProjectList", { state: "list" });
    await projectBarShot(page, true, false);
    await page.getByRole("button", { name: /^Closed/ }).click();
    await expect(
      page.getByRole("region", { name: "Closed", exact: true }).getByRole("listitem").first(),
    ).toContainText("Earlier canceled");
    await shot(page, "DeskProjectList", { state: "closed" });
    await page.getByRole("button", { name: "New Project" }).click();
    await page.getByRole("textbox", { name: "Repository remote" }).fill("acme");
    await expect(
      page
        .getByRole("group", { name: "Repository suggestions" })
        .getByRole("button", { name: "github.com/acme/pay" }),
    ).toBeVisible();
    await shot(page, "DeskNewProject", { state: "repository-suggestions" });
    await page.keyboard.press("Escape");

    await memberContext.setOffline(true);
    await expect(memberPage.locator('[data-slot="workspace-offline-status"]')).toContainText(
      "Offline",
    );
    await memberPage.getByRole("link", { name: "Projects", exact: true }).click();
    await memberPage.getByRole("button", { name: "New Project" }).click();
    const offlineDialog = memberPage.getByRole("dialog", { name: "New Project", exact: true });
    await offlineDialog
      .getByRole("textbox", { name: "Project name", exact: true })
      .fill("Offline launch");
    await offlineDialog.getByRole("button", { name: "Create Project" }).click();
    await expect(projectName(memberPage, "Offline launch")).toBeVisible();
    await editProjectName(memberPage, "Offline launch", "Offline confirmed");
    await expect(memberPage.locator('[data-slot="workspace-offline-status"]')).toContainText(
      "2 changes pending",
    );
    await memberContext.setOffline(false);
    await expect(
      page.locator('[data-slot="project-row"]').filter({ hasText: "Offline confirmed" }),
    ).toHaveCount(1);
    await expect(memberPage.locator('[data-slot="workspace-offline-status"]')).toHaveCount(0);

    await memberContext.setOffline(true);
    await expect(memberPage.locator('[data-slot="workspace-offline-status"]')).toContainText(
      "Offline",
    );
    await memberPage.getByRole("link", { name: "Projects", exact: true }).click();
    await expect(memberPage.getByText("Payments v2", { exact: true })).toBeVisible();
    await memberPage.keyboard.press(`${MOD}+k`);
    const search = memberPage
      .getByRole("dialog", { name: "Command palette" })
      .getByRole("combobox");
    await search.fill("new ledger");
    await memberPage.getByRole("option", { name: "Payments v2", exact: true }).click();
    await editProjectName(memberPage, "Payments v2", "Offline rejected name");
    await expect(projectName(memberPage, "Offline rejected name")).toBeVisible();
    await expect(memberPage.locator('[data-slot="workspace-offline-status"]')).toContainText(
      "1 change pending",
    );

    const demoted = await service.fetch(
      `/v1/workspaces/${workspace.id}/members/${member.accountId}/role`,
      {
        method: "PUT",
        headers: ownerHeaders,
        body: JSON.stringify({ role: "guest" }),
      },
    );
    expect(demoted.status).toBe(200);
    await memberContext.setOffline(false);
    await expect(memberPage.locator('[data-toast-kind="rejected"]')).toContainText(
      "Guests can view Projects",
    );
    await expect(
      memberPage.getByRole("heading", { name: "Payments v2", exact: true }),
    ).toBeVisible();
    await expect(
      memberPage.getByRole("group", { name: "Project properties" }).getByRole("button"),
    ).toHaveCount(0);
    await expect(memberPage.getByRole("button", { name: "Edit summary" })).toHaveCount(0);
    await expect(memberPage.getByRole("button", { name: "Project icon and color" })).toHaveCount(0);
    await expect(memberPage.getByRole("button", { name: "Undo" })).toHaveCount(0);
    await shot(memberPage, "DeskProjectDetail", { state: "guest", width: "wide" });
    await memberPage.setViewportSize({ width: 1100, height: 900 });
    await shot(memberPage, "DeskProjectDetail", { state: "guest", width: "narrow" });
    await memberPage.setViewportSize({ width: 1440, height: 900 });
    await memberPage.getByRole("link", { name: "Projects", exact: true }).click();
    await expect(memberPage.getByRole("button", { name: "New Project" })).toHaveCount(0);
    await shot(memberPage, "DeskProjectList", { state: "guest" });
    await projectBarShot(memberPage, true, true);
  } finally {
    await memberContext?.close();
    await projectService?.dispose();
    await local?.dispose();
    await core.stop();
    rmSync(root, { recursive: true, force: true });
  }
});

test("Project creation, workspace overlay, palette, Undo and clipboard in Electron @desktop", async () => {
  test.skip(process.env.SIGO_TEST_DESKTOP !== "1", "Requires an Electron graphical session.");
  test.setTimeout(90_000);
  const root = mkdtempSync("/tmp/sigo-desktop-projects-");
  const core = await startCore(join(root, "core"), "desktop-projects");
  const github = fakeGitHub();
  let site: Awaited<ReturnType<typeof startAccountSite>> | undefined;
  let app: Awaited<ReturnType<typeof launchDesktop>> | undefined;
  try {
    site = await startAccountSite({ github });
    app = await launchDesktop(root, site.service.origin, {
      env: { HC_SOCKET: core.socketPath },
    });
    const page = await app.firstWindow();
    await page.emulateMedia({ colorScheme: "light" });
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
    await expect(page.getByRole("heading", { name: "No Projects in Payments yet" })).toBeVisible();
    await recordDesignShot(page, {
      board: "DeskProjectList",
      state: { platform: "desktop", state: "empty" },
      theme: "light",
    });
    await page.getByRole("button", { name: "New Project" }).click();
    const dialog = page.getByRole("dialog", { name: "New Project", exact: true });
    await expect(dialog.getByRole("textbox", { name: "Project name", exact: true })).toBeFocused();
    await recordDesignShot(page, {
      board: "DeskNewProject",
      state: { platform: "desktop", state: "default" },
      theme: "light",
    });
    await dialog.getByRole("textbox", { name: "Project name", exact: true }).fill("Payments v2");
    await dialog.getByRole("button", { name: "Create Project" }).click();
    await expect(projectName(page, "Payments v2")).toBeVisible();
    await recordDesignShot(page, {
      board: "DeskProjectDetail",
      state: { platform: "desktop", state: "overview", width: "wide" },
      theme: "light",
    });
    await editProjectName(page, "Payments v2", "Native edit");
    await expect(projectName(page, "Native edit")).toBeVisible();
    await page.keyboard.press(`${MOD}+z`);
    await expect(projectName(page, "Payments v2")).toBeVisible();
    await page.getByRole("button", { name: "Project actions" }).click();
    await page.getByRole("menuitem", { name: "Copy link" }).click();
    await expect(
      page.getByRole("status").filter({ hasText: "Copied link to Payments v2" }),
    ).toBeVisible();
    const link = await app.evaluate(({ clipboard }) => clipboard.readText());
    expect(new URL(link).searchParams.get("project")).toMatch(/^payments-v2-[a-f0-9]{12}$/);
    await page.getByRole("link", { name: "Projects", exact: true }).click();
    await expect(page.locator('[data-slot="project-row"]')).toHaveCount(1);
    await recordDesignShot(page, {
      board: "DeskProjectList",
      state: { platform: "desktop", state: "list" },
      theme: "light",
    });
    await recordDesignShot(page.locator('[data-slot="workspace-top-bar"]'), {
      board: "DeskWorkspaceBar",
      state: {
        platform: "desktop",
        tab: "projects",
        menu: "closed",
        workspace: "payments",
        primary: "true",
        offline: "false",
        guest: "false",
      },
      theme: "light",
    });
    await page.keyboard.press(`${MOD}+k`);
    await page
      .getByRole("dialog", { name: "Command palette" })
      .getByRole("combobox")
      .fill("payments v2");
    await page.getByRole("option", { name: "Payments v2" }).click();
    await expect(projectName(page, "Payments v2")).toBeVisible();
  } finally {
    await app?.close();
    await site?.dispose();
    await core.stop();
    rmSync(root, { recursive: true, force: true });
  }
});
