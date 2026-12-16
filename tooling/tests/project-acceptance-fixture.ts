import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, type Browser, type BrowserContext, type Page } from "@playwright/test";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import { fakeGitHub } from "../../apps/server/test/fake-github.ts";
import { addWorkspaceMember } from "../../apps/server/test/workspaces.ts";
import { createWorkspaceHttpClient } from "../../contexts/workspaces/src/client.ts";
import { workspaceSchema } from "../../contexts/workspaces/src/contract.ts";
import { signInAs, startLocalService } from "./account-fixture.ts";
import { startCore } from "./core-fixture.ts";
import { launchDesktop, signInDesktop } from "./desktop-fixture.ts";
import { startLocalEnvironment } from "./local-environment.ts";

export type ProjectPlatform = "web" | "desktop";

export const projectMod = process.platform === "darwin" ? "Meta" : "Control";
export const projectViewport = { width: 1440, height: 900 };

export async function startProjectAcceptance(
  browser: Browser,
  platform: ProjectPlatform,
  { bulkTasksHost = false } = {},
) {
  const root = mkdtempSync("/tmp/sigo-project-acc-");
  const contexts: BrowserContext[] = [];
  let app: Awaited<ReturnType<typeof launchDesktop>> | undefined;
  let local: Awaited<ReturnType<typeof startLocalEnvironment>> | undefined;
  let service: Awaited<ReturnType<typeof startLocalService>>["service"] | undefined;
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  async function dispose() {
    try {
      await Promise.allSettled(contexts.map((context) => context.close()));
      await app?.close();
    } finally {
      try {
        await Promise.all([service?.dispose(), local?.dispose()]);
      } finally {
        await core?.stop();
        rmSync(root, { recursive: true, force: true });
      }
    }
  }

  try {
    core = await startCore(join(root, "core"), "project-acceptance");
    const isolatedCore = core;
    if (process.env.SIGO_TEST_HC) {
      await expect
        .poll(async () => (await isolatedCore.probe().catch(() => undefined))?.pid ?? 0, {
          message: "isolated PTY probe PID",
        })
        .toBeGreaterThan(0);
    }
    const probe = await core.probe();
    const environment = await startLocalEnvironment({ root, coreSocket: core.socketPath });
    local = environment;
    const github = fakeGitHub({ id: 732, login: "mei", name: "Mei", email: "mei@example.test" });
    const { service: server } = await startLocalService({
      webOrigin: local.origin,
      github,
      bulkTasksHost,
    });
    service = server;
    const db = await server.d1();
    const owner = await createTestAccount(db, { name: "Leen" });
    const member = await createTestAccount(db, { name: "Mei", email: "mei@example.test" });
    const headers = {
      Authorization: `Bearer ${owner.sessionToken}`,
      "Content-Type": "application/json",
    };
    const created = await server.fetch("/v1/workspaces", {
      method: "POST",
      headers,
      body: JSON.stringify({ name: "Payments", key: "PAY", color: "tile-1" }),
    });
    expect(created.status).toBe(201);
    const workspace = workspaceSchema.parse(await created.json());
    await addWorkspaceMember(db, workspace.id, member, { invitedBy: owner });
    const client = createWorkspaceHttpClient({
      workspaceId: workspace.id,
      serviceOrigin: server.origin.origin,
      getToken: () => owner.sessionToken,
    });

    const workspaceUrl = (base: string, project?: string) => {
      const url = new URL(base);
      url.searchParams.delete("settings");
      url.searchParams.set("workspaces", workspace.id);
      url.searchParams.set("tab", "projects");
      if (project) url.searchParams.set("project", project);
      else url.searchParams.delete("project");
      return url.href;
    };
    async function openWeb(sessionToken: string) {
      const context = await browser.newContext({
        viewport: projectViewport,
        colorScheme: "light",
        reducedMotion: "reduce",
        deviceScaleFactor: process.env.SIGO_DESIGN_SHOTS ? 2 : 1,
      });
      contexts.push(context);
      const page = await context.newPage();
      await environment.signIn(page);
      await signInAs(page, server, sessionToken);
      const base = new URL(environment.href);
      base.searchParams.set("service", server.origin.origin);
      await page.goto(workspaceUrl(base.href));
      return page;
    }

    async function openMember(): Promise<Page> {
      if (platform === "web") return openWeb(member.sessionToken);
      const desktopRoot = join(root, "electron");
      mkdirSync(desktopRoot);
      app = await launchDesktop(desktopRoot, server.origin, {
        env: { HC_SOCKET: isolatedCore.socketPath },
      });
      const page = await app.firstWindow();
      await page.setViewportSize(projectViewport);
      await page.emulateMedia({ colorScheme: "light" });
      // Keyboard activation keeps the normal authorization flow independent of Electron window focus.
      await signInDesktop(app, page, server, github, "keyboard");
      await expect(page.getByRole("region", { name: "Account" })).toContainText("Mei");
      await page.goto(workspaceUrl(page.url()));
      return page;
    }

    return {
      client,
      dispose,
      get desktopApp() {
        return app;
      },
      member,
      openMember,
      openOwner: () => openWeb(owner.sessionToken),
      async openGuest() {
        const guest = await createTestAccount(db, { name: "Guest observer" });
        await addWorkspaceMember(db, workspace.id, guest, { role: "guest", invitedBy: owner });
        return openWeb(guest.sessionToken);
      },
      owner,
      service: server,
      workspace,
      workspaceUrl,
      async demoteMember() {
        const demoted = await server.fetch(
          `/v1/workspaces/${workspace.id}/members/${member.accountId}/role`,
          {
            method: "PUT",
            headers,
            body: JSON.stringify({ role: "guest" }),
          },
        );
        expect(demoted.status).toBe(200);
      },
      environment: {
        coreSocket: core.socketPath,
        probePid: probe.pid,
        web: local.origin,
        service: server.origin.origin,
      },
    };
  } catch (error) {
    await dispose();
    throw error;
  }
}

export type ProjectAcceptance = Awaited<ReturnType<typeof startProjectAcceptance>>;

export function projectNameField(page: Page) {
  return page.getByRole("textbox", { name: "Project name", exact: true });
}

export async function createProject(page: Page, name: string, brief?: string) {
  await page.getByRole("button", { name: "New Project", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "New Project" });
  await dialog.getByRole("textbox", { name: "Project name", exact: true }).fill(name);
  if (brief) {
    await dialog
      .getByRole("textbox", { name: "Summary", exact: true })
      .fill("Move card checkout to the new ledger and 3DS2");
    await dialog.getByRole("button", { name: /^Write a brief/ }).click();
    await dialog.getByRole("textbox", { name: "Brief", exact: true }).fill(brief);
  }
  await dialog.getByRole("button", { name: "Create Project", exact: true }).click();
  await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
}

export function projectRow(page: Page, name: string) {
  return page
    .locator('[data-slot="project-row"]')
    .filter({ has: page.getByText(name, { exact: true }) });
}

export function projectTab(page: Page, name: string | RegExp) {
  return page.getByRole("tablist", { name: "Project tabs" }).getByRole("tab", { name });
}
