import { expect, test as base, type Page } from "@playwright/test";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import { initialWorkspaceSyncRequest } from "../../apps/server/test/workspace-sync-request.ts";
import { seedWorkspaces } from "../../apps/server/test/workspaces.ts";
import { createWorkspaceHttpClient } from "../../contexts/workspaces/src/client.ts";
import { signInAs, startAccountSite } from "./account-fixture.ts";

// What an open page does when its Workspace, or a name in its address, changes on another device (ADR-0136).

async function start(page: Page) {
  const site = await startAccountSite();
  const db = await site.service.d1();
  const owner = await createTestAccount(db, { name: "Leen" });
  const id = crypto.randomUUID();
  await seedWorkspaces(db, owner, [{ id, name: "Payments", key: "PAY", address: "payments" }]);
  await signInAs(page, site.service, owner.sessionToken);
  const service = site.service.origin.origin;
  const call = async (path: string, method: string, body: object) => {
    const answer = await site.service.fetch(`/v1/workspaces/${id}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${owner.sessionToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });
    expect(answer.ok).toBe(true);
    return answer;
  };
  const mutate = async (type: string, payload: object) => {
    const answer = await site.service.fetch(
      `/v1/workspaces/${id}/sync/rpc/mutate`,
      initialWorkspaceSyncRequest(
        { Authorization: `Bearer ${owner.sessionToken}` },
        { mutationId: crypto.randomUUID(), type, payload },
      ),
    );
    expect(answer.status).toBe(200);
  };
  await mutate("tasks.create", {
    id: crypto.randomUUID(),
    title: "Fix payment",
    statusId: "status_planned",
  });
  const client = createWorkspaceHttpClient({
    workspaceId: id,
    serviceOrigin: service,
    getToken: () => owner.sessionToken,
  });
  return {
    id,
    db,
    service: site.service,
    owner,
    mutate,
    call,
    url: (path: string, query = "") =>
      `${new URL(site.entry).origin}${path}?service=${encodeURIComponent(service)}${query}`,
    async projectId(): Promise<unknown> {
      const snapshot = await client.pull({ sinceSeq: 0 });
      if (snapshot.mode !== "snapshot") throw new Error("Expected a snapshot");
      const found = snapshot.collections.find(({ collection }) => collection === "projects");
      const [project] = found?.items ?? [];
      return project && typeof project === "object" && "id" in project ? project.id : undefined;
    },
    dispose: () => site.dispose(),
  };
}

const test = base.extend<{ site: Awaited<ReturnType<typeof start>> }>({
  site: async ({ page }, use) => {
    const site = await start(page);
    await use(site);
    await site.dispose();
  },
});
test.setTimeout(90_000);
test.use({ viewport: { width: 1440, height: 900 }, actionTimeout: 8000 });

const TASK = "PAY-1 Fix payment - Payments";
/** The person comes back to the window. */
const comeBack = (page: Page) => page.evaluate(() => window.dispatchEvent(new Event("focus")));

async function newProject(page: Page, name: string) {
  await page.getByRole("button", { name: "New Project", exact: true }).click();
  await page.getByRole("textbox", { name: "What should be true when it is done?" }).fill(name);
  await page.getByRole("button", { name: "Create Project", exact: true }).click();
  const field = page.getByRole("textbox", { name: "Project name", exact: true });
  await expect(field).toHaveValue(name);
  await field.press("Enter");
}

test("an open Task stays open with its draft when the Workspace URL changes elsewhere", async ({
  page,
  site,
}) => {
  await page.goto(site.url("/payments/tasks/PAY-1"));
  await expect(page).toHaveTitle(TASK);
  const replicas = () =>
    page.evaluate(
      () => Object.keys(localStorage).filter((key) => key.includes("sync-replica")).length,
    );
  await expect.poll(replicas).toBe(1);
  await page.evaluate(() => {
    new MutationObserver(() => {
      if (document.body.textContent?.includes("You no longer have access"))
        document.documentElement.dataset.lostAccess = "true";
    }).observe(document.body, { childList: true, subtree: true, characterData: true });
  });
  await page
    .getByRole("textbox", { name: /comment/i })
    .first()
    .click();
  await page.keyboard.type("Half a thought");
  await site.call("", "PUT", { version: 1, address: "payments-two" });
  await comeBack(page);
  await expect(page).toHaveURL(site.url("/payments-two/tasks/PAY-1"));
  await expect(page.getByText("Half a thought")).toBeVisible();
  await expect(page.locator("html")).not.toHaveAttribute("data-lost-access");
  expect(await replicas()).toBe(1);
  await page.reload();
  await expect(page).toHaveTitle(TASK);
  await expect(page.getByText("Half a thought")).toBeVisible();
});

test("an open Task keeps its local copy when one list of Workspaces leaves it out", async ({
  page,
  site,
}) => {
  await page.goto(site.url("/payments/tasks/PAY-1"));
  await expect(page).toHaveTitle(TASK);
  const replicas = () =>
    page.evaluate(() =>
      Object.keys(localStorage)
        .filter((key) => key.includes("sync-replica"))
        .map((key) => localStorage.getItem(key)?.length ?? 0),
    );
  await expect.poll(async () => (await replicas()).length).toBe(1);
  await page.evaluate(() => {
    new MutationObserver(() => {
      if (document.body.textContent?.includes("You no longer have access"))
        document.body.dataset["lost"] = "true";
    }).observe(document.body, { childList: true, subtree: true });
    const remove = Storage.prototype.removeItem;
    Storage.prototype.removeItem = function (key) {
      if (key.includes("sync-replica")) document.body.dataset["erased"] = "true";
      remove.call(this, key);
    };
  });
  // The Service answers so while a change of the members is being recorded.
  let lists = 0;
  await page.route("**/v1/workspaces", (route) => {
    lists += 1;
    return lists === 1 ? route.fulfill({ json: [] }) : route.continue();
  });
  const confirmed = page.waitForResponse(`**/v1/workspaces/${site.id}`);
  await comeBack(page);
  expect((await confirmed).status()).toBe(200);
  expect(lists).toBeGreaterThan(0);
  await expect(page.getByRole("heading", { name: "Fix payment" })).toBeVisible();
  await expect(page).toHaveTitle(TASK);
  expect(await page.evaluate(() => ({ ...document.body.dataset }))).not.toMatchObject({
    lost: "true",
  });
  expect(await page.evaluate(() => document.body.dataset["erased"])).toBeUndefined();
  expect((await replicas()).length).toBe(1);
});

test("an approved request opens the Task before the list of Workspaces knows it", async ({
  browser,
  page,
  site,
}) => {
  await page.goto(site.url("/payments/tasks"));
  const visitor = await browser.newPage();
  const mei = await createTestAccount(site.db, { name: "Mei", email: "mei@example.test" });
  await signInAs(visitor, site.service, mei.sessionToken);
  await visitor.goto(site.url("/payments/tasks/PAY-1"));
  await visitor.getByRole("button", { name: "Request access", exact: true }).click();
  const requests = async () => {
    const answer = await site.service.fetch(`/v1/workspaces/${site.id}/access-requests`, {
      headers: { Authorization: `Bearer ${site.owner.sessionToken}` },
    });
    return /"id":"([^"]+)"/.exec(await answer.text())?.[1];
  };
  await expect.poll(requests).toBeTruthy();
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await visitor.route("**/v1/workspaces", async (route) => {
    await held;
    await route.continue();
  });
  await site.call(`/access-requests/${await requests()}/approve`, "POST", { role: "member" });
  await visitor.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await comeBack(visitor);
  await expect(visitor.getByRole("heading", { name: "Fix payment" })).toBeVisible({
    timeout: 20_000,
  });
  await expect(visitor.getByText("You no longer have access")).toHaveCount(0);
  release();
  await expect(visitor).toHaveTitle(TASK);
  await visitor.close();
});

test("an old Workspace URL and an old slug are both replaced", async ({ page, site }) => {
  await page.goto(site.url("/payments/projects"));
  await newProject(page, "Alpha");
  await page.getByRole("tab", { name: "Tasks", exact: true }).click();
  await expect(page).toHaveURL(/\/payments\/tasks\?/);
  await expect.poll(site.projectId).toBeTruthy();
  await site.mutate("projects.update", { id: await site.projectId(), name: "Beta" });
  await site.call("", "PUT", { version: 1, address: "payments-two" });
  await page.reload();
  await expect(page).toHaveURL(/\/payments-two\/tasks\?/);
  await expect(page.getByRole("link", { name: "Fix payment" })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole("heading", { name: "Beta", exact: true })).toBeVisible();
  await expect(page).toHaveURL(/\/payments-two\/projects\/beta-/);
  await expect(page).toHaveTitle("Beta - Payments");
});

test("the tab follows a Project, a rename and a sign-out", async ({ page, site }) => {
  await page.goto(site.url("/payments/projects"));
  await newProject(page, "Alpha");
  await page.getByRole("link", { name: "All Projects", exact: true }).click();
  await expect(page).toHaveTitle("Projects - Payments");
  await page
    .locator('[data-slot="project-row"]')
    .filter({ hasText: "Alpha" })
    .getByRole("link")
    .click();
  await expect(page).toHaveTitle("Alpha - Payments");
  await site.call("", "PUT", { version: 1, name: "Ledger" });
  await comeBack(page);
  await expect(page).toHaveTitle("Alpha - Ledger");
  await page.goto(site.url("/payments/tasks/PAY-1", "&settings=account"));
  await expect(page).toHaveTitle("PAY-1 Fix payment - Ledger");
  await page.getByRole("button", { name: "Sign out" }).first().click();
  await expect(page.getByRole("heading", { name: "Sign in to Sigo" })).toBeVisible();
  await expect(page).not.toHaveTitle(/Ledger/);
});

test("a link that a chat app marked opens its Task", async ({ page, site }) => {
  await page.goto(site.url("/payments/tasks/PAY-1", "&utm_source=lark&from=message"));
  await expect(page).toHaveTitle(TASK);
});

test("Open on an invite still leads to the Workspace when its lookup fails", async ({
  page,
  site,
}) => {
  const answer = await site.call("/invite-link", "PUT", { enabled: true });
  const token = /"token":"([^"]+)"|join\/([^"?]+)/.exec(await answer.text());
  await page.goto(site.url(`/join/${token?.[1] ?? token?.[2] ?? ""}`));
  const open = page.getByRole("button", { name: /^Open/ });
  await expect(open).toBeVisible();
  let refused = 0;
  await page.route(`**/v1/workspaces/${site.id}`, (route) => {
    refused += 1;
    return refused === 1 ? route.abort() : route.continue();
  });
  await open.click();
  await expect(page).toHaveURL(/\/payments\/tasks/);
  expect(refused).toBeGreaterThan(0);
});

test("a link opens its Workspace after a moment in which the Service does not show it", async ({
  page,
  site,
}) => {
  // The Service answers so while a change of the members is being recorded.
  let lookups = 0;
  await page.route("**/v1/workspaces", (route) => route.fulfill({ json: [] }), { times: 1 });
  await page.route("**/v1/workspaces/resolve-address?*", (route) => {
    lookups += 1;
    return lookups === 1
      ? route.fulfill({ status: 404, json: { code: "NOT_FOUND", message: "Not Found" } })
      : route.continue();
  });
  await page.goto(site.url("/payments/tasks/PAY-1"));
  await expect(page).toHaveTitle(TASK);
  expect(lookups).toBe(2);
});
