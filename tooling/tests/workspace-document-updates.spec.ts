import { expect, test } from "@playwright/test";

import { createDocumentId } from "../../contexts/documents/src/contract.ts";
import { startProjectAcceptance } from "./project-acceptance-fixture.ts";
import { captureProjectDesign } from "./project-design-shots.ts";

test("a Guest follows a Document and opens its first unread comment from mixed Updates", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const fixture = await startProjectAcceptance(browser);
  try {
    const guest = await fixture.addGuest();
    const send = (type: string, payload: object) =>
      fixture.client.mutate({ type, payload, mutationId: crypto.randomUUID() });
    const id = createDocumentId(Date.now());
    const title = "Checkout runbook";
    await send("documents.create", { id, title });
    await send("tasks.create", { id: "pay", title: "Safari checkout" });
    const page = await fixture.openGuest(guest);
    const other = await fixture.openGuest(guest);
    const docs = page.getByRole("tab", { name: "Documents", exact: true });
    await docs.click();
    await page.getByRole("button", { name: "Comments", exact: true }).click();
    const follow = page.getByRole("button", { name: "Follow", exact: true });
    await expect(follow).toBeVisible();
    await follow.hover();
    await expect(page.getByRole("tooltip")).toContainText("Leen follows it");
    await follow.click();
    const following = page.getByRole("button", { name: "Following", exact: true });
    await expect(following).toHaveAttribute("aria-pressed", "true");
    await following.click();
    await follow.click();
    const second = createDocumentId(Date.now());
    await send("documents.create", { id: second, title: "Incident log" });
    await page.getByRole("button", { name: "Incident log", exact: true }).click();

    await other.getByRole("tab", { name: "Tasks", exact: true }).click();
    const updates = other.getByRole("button", { name: /^Updates/ });
    const subject = { kind: "document", id };
    await send("comments.post", {
      id: "first",
      subject,
      body: "Check the trace",
      anchor: {
        start: "AAEA",
        end: "AAEB",
        blockId: "p",
        generation: 1,
        quote: "Hello",
        state: "anchored",
      },
    });

    await send("comments.post", {
      id: "urgent",
      subject: { kind: "task", id: "pay" },
      body: `[@Guest observer](sigo://member/${guest.accountId}) your thoughts?`,
    });
    await send("comments.post", { id: "second", threadId: "first", body: "See the logs" });
    const unread = page.getByRole("button", { name: title + ", new comments" });
    await expect(unread.getByText(title)).toHaveCSS("font-weight", "600");
    await captureProjectDesign(page, "web", "DeskWorkspaceDocuments", { state: "tree-unread" }, [
      "wide",
    ]);
    await expect(updates).toHaveAccessibleName("Updates, 2 new");
    await updates.click();
    const link = other.getByRole("link", { name: /Checkout runbook/ });
    await expect(link).toContainText("Leen: See the logs");
    await expect(other.getByRole("heading").filter({ hasText: /Mentions you|^New/ })).toHaveText([
      "Mentions you1",
      "New1",
    ]);
    await captureProjectDesign(other, "web", "DeskTaskList", { state: "updates" }, ["wide"]);
    await other.getByRole("button", { name: "Mark all as read" }).click();
    await expect(other.getByRole("heading", { name: "Nothing new" })).toBeVisible();
    await expect(unread).toHaveCount(0);
    await other.getByRole("button", { name: /Undo/ }).click();
    await expect(unread).toBeVisible();
    await expect(updates).toHaveAccessibleName("Updates, 2 new");
    await link.click();
    await expect(
      other
        .getByRole("article", { name: "Comment by Leen" })
        .filter({ hasText: "Check the trace" }),
    ).toBeFocused();
    await expect(unread).toHaveCount(0);
    const reply = other.getByRole("textbox", { name: "Reply" });
    await reply.pressSequentially("@");
    await expect(other.getByRole("option").first()).toContainText("Leen");
    await reply.press("Escape");
    await reply.press("Backspace");
    await reply.pressSequentially("Confirmed");
    await other.getByRole("button", { name: "Reply", exact: true }).click();
    const owner = await fixture.openOwner();
    await owner.getByRole("tab", { name: "Tasks", exact: true }).click();
    await owner.getByRole("button", { name: /^Updates/ }).click();
    await expect(owner.getByRole("link", { name: /, Document, Guest observer/ })).toContainText(
      "Guest observer: Confirmed",
    );
    // The host can keep a background surface mounted with its last dimensions.
    await other.evaluate(() => {
      document.documentElement.dataset.sigoSurfaceVisible = "false";
      document.dispatchEvent(new Event("sigo-surface-visibility"));
    });
    await send("comments.post", { id: "newer", threadId: "first", body: "One more thing" });
    await expect(
      other.getByRole("article", { name: "Comment by Leen" }).filter({ hasText: "One more thing" }),
    ).toBeAttached();
    await expect(unread).toBeVisible();
    await other.evaluate(() => {
      document.documentElement.dataset.sigoSurfaceVisible = "true";
      document.dispatchEvent(new Event("sigo-surface-visibility"));
    });
    await expect(unread).toHaveCount(0);
  } finally {
    await fixture.dispose();
  }
});
