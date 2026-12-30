import { expect, test, type Page } from "@playwright/test";

import { POST_COMMENT_MUTATION } from "../../contexts/comments/src/contract.ts";
import { CREATE_TASK_MUTATION } from "../../contexts/tasks/src/contract.ts";
import { createWorkspaceHttpClient } from "../../contexts/workspaces/src/client.ts";
import { projectMod, startProjectAcceptance } from "./project-acceptance-fixture.ts";

// How a discussion ends and goes on (TaskActivity board, `resolved` and `conclusion`; decision 0215).

const REPLY = "Leave a reply\u2026";
const FIRST = "Only Safari 17 is affected. Keep Chrome and Firefox unchanged.";
const ANSWER = "Safari 17.0 and 17.2 fail, 17.1 works. We fix all of 17.";
const CHINESE = "地址表单打开时点击会丢失，关闭后恢复正常。".repeat(8);

const activity = (page: Page) => page.getByRole("region", { name: "Activity", exact: true });
const texts = (page: Page) => activity(page).getByRole("article").locator(".sigo-rich-text");
const button = (page: Page, name: string | RegExp) => activity(page).getByRole("button", { name });

async function openTask(page: Page) {
  await page.getByRole("tab", { name: "Tasks", exact: true }).click();
  await page.getByRole("link", { name: /Fix Safari pay click/ }).click();
  await expect(texts(page).first()).toBeVisible();
}

async function choose(page: Page, comment: string, item: string) {
  const article = activity(page).getByRole("article").filter({ hasText: comment });
  await article.hover();
  await article.getByRole("button", { name: /^More actions/ }).click();
  await page.getByRole("menuitem", { name: item, exact: true }).click();
}

test("two people end a discussion, and a reply written offline goes on with it", async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const fixture = await startProjectAcceptance(browser);
  try {
    const client = createWorkspaceHttpClient({
      workspaceId: fixture.workspace.id,
      serviceOrigin: fixture.service.origin.origin,
      getToken: () => fixture.member.sessionToken,
    });
    const mei = (type: string, payload: Record<string, unknown>) =>
      client.mutate({ mutationId: crypto.randomUUID(), type, payload });
    await mei(CREATE_TASK_MUTATION, { id: "pay-click", title: "Fix Safari pay click" });
    await mei(POST_COMMENT_MUTATION, {
      id: "first",
      subject: { kind: "task", id: "pay-click" },
      body: FIRST,
    });
    await mei(POST_COMMENT_MUTATION, { id: "check", threadId: "first", body: "I check." });
    await mei(POST_COMMENT_MUTATION, { id: "answer", threadId: "first", body: ANSWER });
    await mei(POST_COMMENT_MUTATION, {
      id: "chinese",
      subject: { kind: "task", id: "pay-click" },
      body: CHINESE,
    });

    const [leen, guest] = await Promise.all([fixture.openOwner(), fixture.openGuest()]);
    await Promise.all([openTask(leen), openTask(guest)]);

    // A Guest settles it with an answer. It does not fold under somebody who has it open.
    await choose(guest, ANSWER, "Resolve with this reply");
    await expect(texts(guest)).toHaveText([FIRST, ANSWER, CHINESE]);
    await expect(button(guest, "1 more reply")).toBeVisible();
    await expect(button(leen, "Hide 1 reply")).toBeVisible();
    await expect(texts(leen)).toHaveText([FIRST, "I check.", ANSWER, CHINESE]);
    await leen.reload();
    await expect(texts(leen)).toHaveText([FIRST, ANSWER, CHINESE]);

    // Undone, it is open again for everyone.
    await guest.keyboard.press(`${projectMod}+z`);
    await expect(texts(guest)).toHaveCount(4);
    await expect(texts(leen)).toHaveCount(4);
    await expect(activity(leen).getByText("Conclusion")).toHaveCount(0);

    // The owner writes a reply on the train while the Guest resolves the thread.
    await leen.context().setOffline(true);
    await button(leen, REPLY).first().click();
    await expect(activity(leen).getByRole("textbox", { name: REPLY })).toBeFocused();
    await leen.keyboard.type("17.1 fails for me");
    await leen.keyboard.press(`${projectMod}+Enter`);
    await expect(texts(leen)).toHaveCount(5);
    await choose(guest, FIRST, "Resolve thread");
    await expect(button(guest, /Resolved, 2 replies/)).toBeFocused();
    await expect(texts(guest)).toHaveText([CHINESE]);
    // Sent after the reply below, it would rightly resolve the thread again.
    await expect(guest.locator('[data-slot="workspace-offline-status"]')).toHaveCount(0);
    await guest.reload();
    await expect(button(guest, /Resolved, 2 replies/)).toContainText(FIRST);

    await leen.context().setOffline(false);
    const everything = [FIRST, "I check.", ANSWER, "17.1 fails for me", CHINESE];
    for (const page of [guest, leen]) {
      await expect(texts(page)).toHaveText(everything, { timeout: 20_000 });
      await expect(button(page, /Resolved/)).toHaveCount(0);
    }

    // The line of a long Chinese comment fits a narrow page.
    await guest.setViewportSize({ width: 720, height: 800 });
    await choose(guest, CHINESE, "Resolve thread");
    const line = button(guest, /Resolved$/);
    await expect(line).toBeVisible();
    expect((await line.boundingBox())!.height).toBe(34);
    const scroller = guest.locator('[data-slot="task-detail-scroll"]');
    expect(await scroller.evaluate((box) => box.scrollWidth - box.clientWidth)).toBe(0);
    if (process.env.SIGO_COMMENT_SHOTS)
      await guest.screenshot({ path: `${process.env.SIGO_COMMENT_SHOTS}/narrow-resolved.png` });

    await line.click();
    await choose(guest, CHINESE, "Reopen thread");
    await expect(line).toHaveCount(0);
  } finally {
    await fixture.dispose();
  }
});
