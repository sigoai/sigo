import { expect, test, type Page } from "@playwright/test";

import { addWorkspaceMember } from "../../apps/server/test/workspaces.ts";
import { createDocumentId } from "../../contexts/documents/src/contract.ts";
import { createWorkspaceHttpClient } from "../../contexts/workspaces/src/client.ts";
import { workspaceSchema } from "../../contexts/workspaces/src/contract.ts";
import { startProjectAcceptance } from "./project-acceptance-fixture.ts";
import { captureProjectDesign } from "./project-design-shots.ts";

const waiting = (page: Page) => page.locator('[data-slot="waiting-mention"]');
const icon = (page: Page) => page.getByRole("link", { name: /^Tasks/ });

test("a Guest opens a Document mention and returns from the linked Task", async ({ browser }) => {
  test.setTimeout(120_000);
  const fixture = await startProjectAcceptance(browser);
  try {
    const guest = await fixture.addGuest();
    const send = (type: string, payload: object) =>
      fixture.client.mutate({ type, payload, mutationId: crypto.randomUUID() });
    const id = createDocumentId(Date.now());
    await send("tasks.create", { id: "pay", title: "Safari checkout" });
    await send("documents.create", { id, title: "Checkout runbook" });
    const page = await fixture.openGuest(guest);
    const other = await fixture.openGuest(guest);
    await page.getByRole("tab", { name: "Tasks", exact: true }).click();
    const writer = await fixture.openOwner();
    await writer.getByRole("tab", { name: "Documents", exact: true }).click();
    const body = writer.getByRole("textbox", { name: "Document body" });
    await body.click();
    await writer.keyboard.type("Review this");
    await writer.keyboard.press("Shift+ArrowUp");
    await writer.getByRole("button", { name: "Comment", exact: true }).click();
    const input = writer.getByRole("textbox", { name: "Add a comment" });
    await input.pressSequentially("@");
    const choices = writer.getByRole("option");
    await expect(choices).toHaveCount(3);
    await expect(choices.filter({ hasText: /Leen$/ })).toBeVisible();
    await expect(choices.filter({ hasText: /Mei$/ })).toBeVisible();
    await choices.filter({ hasText: /Guest observer.*Guest$/ }).click();
    await writer.keyboard.type("see #saf");
    await expect(choices).toHaveText([/PAY-1.*Safari checkout/]);
    await writer.keyboard.press("Enter");
    await writer.getByRole("button", { name: "Comment", exact: true }).click();
    for (const device of [page, other]) {
      await expect(icon(device)).toHaveAccessibleName("Tasks, someone waits for you");
      await expect(waiting(device)).toHaveAccessibleName("Checkout runbook");
      await expect(waiting(device)).toContainText("Leen mentioned you in a Document");
      await expect(waiting(device)).toContainText("@Guest observer see PAY-1");
    }
    await captureProjectDesign(page, "web", "DeskWorkspaceWaiting", { state: "document-mention" });
    await waiting(other).getByRole("button", { name: "Later" }).click();
    await expect(waiting(other)).toHaveCount(0);
    await expect(icon(other)).toHaveAccessibleName("Tasks, someone waits for you");
    await waiting(page).getByRole("button", { name: "Open" }).click();
    const comment = page.getByRole("article", { name: "Comment by Leen" });
    await expect(comment).toBeInViewport();
    await expect(comment).toBeFocused();
    for (const device of [page, other]) await expect(icon(device)).toHaveAccessibleName("Tasks");
    await page.getByRole("textbox", { name: "Reply" }).pressSequentially("Confirmed");
    await page.getByRole("button", { name: "Reply", exact: true }).click();
    await expect(
      writer
        .getByRole("article", { name: "Comment by Guest observer" })
        .filter({ hasText: "Confirmed" }),
    ).toBeVisible();
    await page.getByRole("tab", { name: "Tasks", exact: true }).click();
    await page.getByRole("link", { name: "Safari checkout" }).click();
    const activity = page.getByRole("region", { name: "Activity", exact: true });
    await expect(activity).toContainText("Mentioned in Checkout runbook by Leen");
    await activity.getByRole("link", { name: "Checkout runbook" }).click();
    await expect(comment).toBeInViewport();
    await expect(comment).toBeFocused();
  } finally {
    await fixture.dispose();
  }
});

test("a Document mention in another Workspace says where and leads to the comment", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const fixture = await startProjectAcceptance(browser);
  try {
    const { owner, member, service } = fixture;
    const response = await service.fetch("/v1/workspaces", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${member.sessionToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        name: "Design Crit",
        key: "CRIT",
        address: "design-crit",
        color: "tile-2",
      }),
    });
    const crit = workspaceSchema.parse(await response.json());
    await addWorkspaceMember(await service.d1(), crit.id, owner, { invitedBy: member });
    const client = createWorkspaceHttpClient({
      workspaceId: crit.id,
      serviceOrigin: service.origin.origin,
      getToken: () => member.sessionToken,
    });
    const id = createDocumentId(Date.now());
    await client.mutate({
      mutationId: crypto.randomUUID(),
      type: "documents.create",
      payload: { id, title: "Color guide" },
    });
    const page = await fixture.openOwner();
    await client.mutate({
      mutationId: crypto.randomUUID(),
      type: "comments.post",
      payload: {
        id: "crit",
        subject: { kind: "document", id },
        body: `[@Leen](sigo://member/${owner.accountId}) red or blue?`,
        anchor: {
          start: "AAEA",
          end: "AAEB",
          blockId: "p",
          generation: 1,
          quote: "Hello",
          state: "anchored",
        },
      },
    });
    await expect(async () => {
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      await expect(waiting(page)).toContainText("Mei mentioned you in a Document · Design Crit", {
        timeout: 1_000,
      });
    }).toPass({ timeout: 20_000 });
    await waiting(page).getByRole("button", { name: "Open" }).click();
    await expect(page.locator('[data-comment-id="crit"]')).toBeFocused();
    await expect(icon(page)).toHaveAccessibleName("Tasks");
    await expect(waiting(page)).toHaveCount(0);
  } finally {
    await fixture.dispose();
  }
});
