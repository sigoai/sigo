import { expect, test } from "@playwright/test";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import { grantRpc } from "../../apps/server/test/grant-fixtures.ts";
import { workspaceSchema } from "../../contexts/workspaces/src/contract.ts";
import { signInAs, startAccountSite } from "./account-fixture.ts";
import { pageUrl } from "./page-url.ts";

test.use({ timezoneId: "Asia/Shanghai" });
test("a frozen Workspace shows the full three-day recovery window and keeps its neighbor usable", async ({
  page,
}) => {
  const site = await startAccountSite();
  try {
    const db = await site.service.d1();
    const owner = await createTestAccount(db);
    async function create(name: string, key: string) {
      const result = await site.service.fetch("/v1/workspaces", {
        method: "POST",
        headers: {
          Authorization: "Bearer " + owner.sessionToken,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ name, key, address: key.toLowerCase(), color: "tile-1" }),
      });
      return workspaceSchema.parse(await result.json()).id;
    }
    const workspaceId = await create("Payments", "PAY");
    await create("Reports", "REP");
    const operationId = crypto.randomUUID();
    const command = { type: "freeze", bindingId: workspaceId, recoveryGeneration: 1, operationId };
    await grantRpc(db, workspaceId, "recovery", { subject: JSON.stringify(command) });
    const frozenAt = Date.UTC(2026, 11, 24, 11);
    await db
      .prepare(
        `INSERT INTO workspace_recovery_notices
         (workspace_id, operation_id, recovery_generation, point_at, frozen_at, updated_at)
         VALUES (?, ?, 2, ?, ?, ?)`,
      )
      .bind(workspaceId, operationId, Date.UTC(2026, 11, 21, 11), frozenAt, frozenAt)
      .run();
    await signInAs(page, site.service, owner.sessionToken);
    await page.goto(pageUrl(site.entry, site.service, { kind: "tasks", address: "pay" }));
    await expect(page.getByText("Pausing Workspace changes")).toBeVisible();
    await expect(page.locator("dd")).toHaveText([/Dec 21, 2026.*19:00/, /Dec 24, 2026.*19:00/]);
    await expect(page.getByRole("button", { name: "New Task" })).toHaveCount(0);
    if (process.env.SIGO_DESIGN_REVIEW_OUT)
      await page.screenshot({ path: process.env.SIGO_DESIGN_REVIEW_OUT + "/frozen.png" });
    await page.getByRole("button", { name: "Payments, switch Workspace" }).click();
    await page.getByText("Reports", { exact: true }).click();
    await expect(page.getByRole("heading", { name: "What needs to be done?" })).toBeVisible();
  } finally {
    await site.dispose();
  }
});
