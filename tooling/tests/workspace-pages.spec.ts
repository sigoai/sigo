import { expect, test } from "@playwright/test";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import { initialWorkspaceSyncRequest } from "../../apps/server/test/workspace-sync-request.ts";
import { signInAs } from "./account-fixture.ts";
import { startProjectAcceptance } from "./project-acceptance-fixture.ts";
import { captureProjectDesign } from "./project-design-shots.ts";

test.setTimeout(90_000);
test.use({
  viewport: { width: 1440, height: 900 },
  deviceScaleFactor: process.env.SIGO_DESIGN_SHOTS ? 2 : 1,
  actionTimeout: 8000,
});

test("Workspace addresses distinguish missing, offline and private pages", async ({ browser }) => {
  const fixture = await startProjectAcceptance(browser);
  try {
    const page = await fixture.openOwner();
    const { web, service } = fixture.environment;
    const suffix = "?service=" + encodeURIComponent(service);
    const missing = web + "/unknown/tasks/PAY-1" + suffix;
    await page.goto(missing);
    await expect(
      page.getByRole("heading", { name: "This Workspace does not exist" }),
    ).toBeVisible();
    await captureProjectDesign(page, "web", "DeskWorkspaceNoAccess", { state: "missing" });
    await page.getByRole("button", { name: "Go to Workspaces" }).click();
    await expect(page).toHaveURL(web + "/payments/tasks" + suffix);
    await page.context().setOffline(true);
    await page.getByRole("tab", { name: "Documents", exact: true }).click();
    await expect(page).toHaveURL(web + "/payments/documents" + suffix);
    await page.goBack();
    await expect(page).toHaveURL(web + "/payments/tasks" + suffix);
    await page.goBack();
    await expect(
      page.getByRole("heading", { name: "Connect to open this Workspace" }),
    ).toBeVisible();
    await captureProjectDesign(page, "web", "DeskWorkspaceNoAccess", { state: "offline" });
    await page.context().setOffline(false);
    await expect(
      page.getByRole("heading", { name: "This Workspace does not exist" }),
    ).toBeVisible();

    const stranger = await createTestAccount(await fixture.service.d1());
    const visitor = await browser.newPage();
    try {
      await signInAs(visitor, fixture.service, stranger.sessionToken);
      await visitor.goto(web + "/workspaces" + suffix);
      await expect(
        visitor.getByRole("button", { name: "New Workspace", exact: true }),
      ).toBeVisible();
      const requests: string[] = [];
      visitor.on("request", (request) => {
        if (request.url().startsWith(service)) requests.push(new URL(request.url()).pathname);
      });
      for (const resource of ["tasks/PAY-1", "documents/unknown-abcdef"]) {
        const lookup = visitor.waitForResponse((r) =>
          r.url().includes("/workspaces/resolve-address"),
        );
        await visitor.goto(web + "/payments/" + resource + suffix, {
          waitUntil: "domcontentloaded",
        });
        await expect(
          visitor.getByRole("button", { name: "Request access", exact: true }),
        ).toBeVisible();
        expect(await (await lookup).json()).toEqual({
          kind: "request",
          workspaceId: fixture.workspace.id,
        });
        await expect(visitor.locator("body")).not.toContainText("Payments");
      }
      expect(
        requests.filter(
          (path) =>
            path.includes("/sync/") || path.includes("/tasks/") || path.includes("/documents/"),
        ),
      ).toEqual([]);
    } finally {
      await visitor.close();
    }
  } finally {
    await fixture.dispose();
  }
});

test("A Task replaces its old address in place and keeps the list in history", async ({
  browser,
}) => {
  const fixture = await startProjectAcceptance(browser);
  try {
    const { web, service } = fixture.environment;
    const suffix = "?service=" + encodeURIComponent(service);
    const id = crypto.randomUUID();
    const result = await fixture.service.fetch(
      `/v1/workspaces/${fixture.workspace.id}/sync/rpc/mutate`,
      initialWorkspaceSyncRequest(
        { Authorization: `Bearer ${fixture.owner.sessionToken}` },
        {
          mutationId: crypto.randomUUID(),
          type: "tasks.create",
          payload: { id, title: "Fix payment", statusId: "status_planned" },
        },
      ),
    );
    expect(result.status).toBe(200);
    const page = await fixture.openOwner();
    const list =
      web + "/payments/tasks?status=status_planned&service=" + encodeURIComponent(service);
    await page.goto(list);
    const task = page.getByRole("link", { name: "Fix payment" });
    await expect(task).toBeVisible();
    const canonical = web + "/payments/tasks/PAY-1" + suffix;
    await expect(task).toHaveAttribute("href", "/payments/tasks/PAY-1" + suffix);
    await task.click();
    await expect(page).toHaveURL(canonical);
    await expect(page).toHaveTitle("PAY-1 Fix payment - Payments");
    await page.getByRole("button", { name: "Payments, switch Workspace" }).click();
    await page.getByRole("menuitem", { name: "Workspace settings" }).click();
    await expect(page).toHaveURL(/workspaceSettings=general/);
    await page.getByRole("button", { name: "Close Workspace settings" }).click();
    await expect(page).toHaveURL(canonical);
    await page.goto(canonical + "&settings=appearance");
    await expect(page.getByRole("button", { name: "Close Settings" })).toBeVisible();
    await page.getByRole("button", { name: "Close Settings" }).click();
    await expect(page).toHaveURL(canonical);
    await page.goto(list);
    await task.click();
    await page.goBack();
    await expect(page).toHaveURL(list);
    await page.goto(web + "/PAYMENTS/tasks/" + id + suffix);
    await expect(page).toHaveURL(canonical);
    await page.goBack();
    await expect(page).toHaveURL(list);
    await page.goForward();
    await expect(page).toHaveURL(canonical);
    await page.reload();
    await expect(page).toHaveTitle("PAY-1 Fix payment - Payments");
    await page.getByRole("button", { name: "Fix payment", exact: true }).click();
    const input = page.getByRole("textbox", { name: "Task title" });
    await input.fill("New title");
    await input.press("Enter");
    await expect(page).toHaveTitle("PAY-1 New title - Payments");
    const tab = await page.context().newPage();
    await tab.goto(web + "/" + suffix);
    await expect(tab).toHaveURL(canonical);
    await expect(tab).toHaveTitle("PAY-1 New title - Payments");
    await tab.goto(web + "/workspaces" + suffix);
    await expect(tab).toHaveURL(web + "/payments/tasks" + suffix);
    await tab.goto(web + "/payments/tasks?label=1e5&service=" + encodeURIComponent(service));
    await expect(tab).toHaveURL(/label=1e5/);
    await tab.getByRole("button", { name: "Payments, switch Workspace" }).click();
    await tab.getByRole("menuitem", { name: "Workspace settings" }).click();
    await tab.getByRole("button", { name: "Close Workspace settings" }).click();
    await expect(tab).toHaveURL(/label=1e5/);

    // An old location can refer to a Workspace that is no longer in this account.
    const key = encodeURIComponent(service) + ":" + fixture.owner.accountId;
    await tab.evaluate((key) => {
      localStorage.removeItem("sigo:last-location:v2:" + key);
      localStorage.setItem(
        "sigo:last-location:v1:" + key,
        JSON.stringify({ kind: "workspace", workspaceId: crypto.randomUUID() }),
      );
    }, key);
    await tab.goto(web + "/" + suffix);
    await expect(tab).toHaveURL(web + "/payments/tasks" + suffix);
    await expect(tab.getByRole("button", { name: "Payments, switch Workspace" })).toBeVisible();
  } finally {
    await fixture.dispose();
  }
});

test("Every list opens by its address, survives a reload, and keeps its place in history", async ({
  browser,
}) => {
  const fixture = await startProjectAcceptance(browser);
  try {
    const { web, service } = fixture.environment;
    const suffix = "?service=" + encodeURIComponent(service);
    const page = await fixture.openOwner();
    const lists = [
      { path: "/payments/tasks", title: "Tasks - Payments" },
      { path: "/payments/projects", title: "Projects - Payments" },
      { path: "/payments/documents", title: "Documents - Payments" },
      { path: "/payments/explainers", title: "Explainers - Payments" },
      { path: "/explainers", title: "Explainers - Sigo" },
    ];
    const shows = async ({ path, title }: (typeof lists)[number]) => {
      await expect(page).toHaveURL(web + path + suffix);
      await expect(page).toHaveTitle(title);
    };
    for (const list of lists) {
      await page.goto(web + list.path + suffix, { waitUntil: "domcontentloaded" });
      await shows(list);
      await page.reload({ waitUntil: "domcontentloaded" });
      await shows(list);
    }
    for (const list of lists.toReversed().slice(1)) {
      await page.goBack({ waitUntil: "domcontentloaded" });
      await shows(list);
    }
    for (const list of lists.slice(1)) {
      await page.goForward({ waitUntil: "domcontentloaded" });
      await shows(list);
    }
    // The address of a Workspace alone leads to its Tasks.
    await page.goto(web + "/payments" + suffix, { waitUntil: "domcontentloaded" });
    await expect(page).toHaveURL(web + "/payments/tasks" + suffix);
  } finally {
    await fixture.dispose();
  }
});
