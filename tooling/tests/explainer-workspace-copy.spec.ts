import { expect, test, type Page } from "@playwright/test";
import { z } from "zod";

import { createTestAccount, type TestAccount } from "../../apps/server/test/accounts.ts";
import type { TestService } from "../../apps/server/test/service.ts";
import { addWorkspaceMember, seedWorkspaces } from "../../apps/server/test/workspaces.ts";
import { signInAs, startAccountSite } from "./account-fixture.ts";
import { recordDesignShot } from "./design-shot.ts";

const enabled = { SIGO_EXPLAINERS_ENABLED: "true" };
const title = "How a refund reaches the card";

test.use({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });

async function seedSharedExplainer(service: TestService, owner: TestAccount) {
  const d1 = await service.d1();
  const author = await createTestAccount(d1, { name: "Ana" });
  const workspaceId = crypto.randomUUID();
  await seedWorkspaces(d1, owner, [{ id: workspaceId, name: "Payments", key: "PAY" }]);
  await addWorkspaceMember(d1, workspaceId, author);
  const headers = {
    Authorization: `Bearer ${author.sessionToken}`,
    "Content-Type": "application/json",
  };
  const publish = async (id?: string) => {
    const response = await service.fetch("/v1/explainers", {
      method: "POST",
      headers,
      body: JSON.stringify({
        id,
        title,
        html: id
          ? `<h1>${title}</h1><p>We send it in seconds. The bank shows it in three to five days.</p>`
          : "<h1>Original draft</h1>",
        sourceNote: "Private source note",
      }),
    });
    expect(response.status).toBe(201);
    return z.object({ id: z.uuid() }).parse(await response.json()).id;
  };
  const id = await publish();
  const share = await service.fetch(`/v1/explainers/${id}/share`, {
    method: "POST",
    headers,
    body: JSON.stringify({ workspaceId }),
  });
  expect(share.status).toBe(200);
  const { entryId } = z.object({ entryId: z.uuid() }).parse(await share.json());
  await publish(id);
  return {
    author,
    id,
    link(base: string) {
      const url = new URL(base);
      url.pathname = `/payments/explainers/${entryId}`;
      return url.href;
    },
    async leave() {
      const response = await service.fetch(`/v1/workspaces/${workspaceId}/leave`, {
        method: "POST",
        headers,
      });
      expect(response.status).toBe(200);
    },
  };
}

async function assertRetainedReader(page: Page) {
  await expect(page.getByText("by Ana, former member")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole("button", { name: "View v1" })).toHaveCount(0);
  await expect(page.getByText("Private source note")).toHaveCount(0);
  await expect(
    page.frameLocator('iframe[title="Explainer content"]').getByRole("heading", { name: title }),
  ).toBeVisible();
}

async function assertCopyMenu(page: Page) {
  const actions = page.getByRole("button", { name: "Explainer actions" });
  const menu = page.getByRole("menu", { name: "Explainer actions" });
  for (const theme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: theme });
    await expect(page.locator("html")).toHaveClass(
      theme === "dark" ? /\bdark\b/ : /^(?!.*\bdark\b).*$/,
    );
    await recordDesignShot(page, {
      board: "DeskExplainerWorkspace",
      state: { view: "workspace-copy" },
      theme,
    });
    await actions.click();
    await expect(menu.getByRole("menuitem", { name: "Copy link" })).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: /Add to Project/ })).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: /Remove from Payments/ })).toBeVisible();
    await recordDesignShot(page, {
      board: "DeskExplainerWorkspace",
      state: { view: "copy-menu" },
      theme,
    });
    await page.keyboard.press("Escape");
  }
}

test("keeps an open Workspace Explainer reader on the same link after its author leaves", async ({
  page,
}) => {
  const site = await startAccountSite({ bindings: enabled });
  try {
    const { service, entry } = site;
    const owner = await createTestAccount(await service.d1());
    const shared = await seedSharedExplainer(service, owner);
    await signInAs(page, service, owner.sessionToken);
    await page.goto(shared.link(entry));
    await expect(page).toHaveTitle(`${title} - Payments`);
    await expect(page.getByRole("button", { name: "View v1" })).toBeVisible();
    await shared.leave();
    await assertRetainedReader(page);
    await page.reload();
    await assertRetainedReader(page);
    await assertCopyMenu(page);
    await page.getByRole("button", { name: "Explainer actions" }).click();
    await page.getByRole("menuitem", { name: /Remove from Payments/ }).click();
    await page.getByRole("button", { name: "Remove from Payments", exact: true }).click();
    await expect(page.getByRole("heading", { name: "No longer shared" })).toBeVisible();
  } finally {
    await site.dispose();
  }
});

test("personal Explainer links keep the original id on refresh", async ({ page }) => {
  const site = await startAccountSite({ bindings: enabled });
  try {
    const { service, entry } = site;
    const owner = await createTestAccount(await service.d1());
    const shared = await seedSharedExplainer(service, owner);
    await signInAs(page, service, shared.author.sessionToken);
    const url = new URL(entry);
    url.pathname = `/explainers/${shared.id}`;
    await page.goto(url.href);
    await expect(page).toHaveTitle(`${title} - Sigo`);
    await page.reload();
    await expect(page).toHaveTitle(`${title} - Sigo`);
    await expect(page).toHaveURL(url.href);
    await page.getByRole("link", { name: "Explainers", exact: true }).click();
    await expect(page).toHaveURL(/\/explainers\?/);
    await page.goBack();
    await expect(page).toHaveURL(url.href);
  } finally {
    await site.dispose();
  }
});
