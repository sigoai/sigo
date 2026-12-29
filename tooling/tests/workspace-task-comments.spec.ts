import { expect, test, type Page } from "@playwright/test";

import { POST_COMMENT_MUTATION } from "../../contexts/comments/src/contract.ts";
import { CREATE_TASK_MUTATION, UPDATE_TASK_MUTATION } from "../../contexts/tasks/src/contract.ts";
import { createWorkspaceHttpClient } from "../../contexts/workspaces/src/client.ts";
import {
  projectMod,
  startProjectAcceptance,
  type ProjectAcceptance,
} from "./project-acceptance-fixture.ts";
import { captureProjectDesign } from "./project-design-shots.ts";

// Comments on the page of a Task (TaskActivity and DeskTaskDetail boards, decision 0215, ADR-0112).

const TASK_ID = "pay-click";
const REPLY = "Leave a reply\u2026";

const activity = (page: Page) => page.getByRole("region", { name: "Activity", exact: true });
const comments = (page: Page) => activity(page).getByRole("article");
const texts = (page: Page) => comments(page).locator(".sigo-rich-text");
const field = (page: Page, name = "Add a comment") =>
  activity(page).getByRole("textbox", { name, exact: true });

async function seed(fixture: ProjectAcceptance) {
  const as = (sessionToken: string) => {
    const client = createWorkspaceHttpClient({
      workspaceId: fixture.workspace.id,
      serviceOrigin: fixture.service.origin.origin,
      getToken: () => sessionToken,
    });
    return (type: string, payload: Record<string, unknown>) =>
      client.mutate({ mutationId: crypto.randomUUID(), type, payload });
  };
  const mei = as(fixture.member.sessionToken);
  const leen = as(fixture.owner.sessionToken);
  await mei(CREATE_TASK_MUTATION, {
    id: TASK_ID,
    title: "Fix Safari pay click",
    descriptionSource: "markdown",
    descriptionMarkdown: "The pay button on the checkout page does not respond in **Safari 17**.",
  });
  await mei(POST_COMMENT_MUTATION, {
    id: "first",
    subject: { kind: "task", id: TASK_ID },
    body: "Only Safari 17 is affected. Keep Chrome and Firefox unchanged.",
  });
  await leen(POST_COMMENT_MUTATION, {
    id: "confirmed",
    threadId: "first",
    body: "Confirmed on 17.2 as well. 17.1 is fine.",
  });
  await leen(UPDATE_TASK_MUTATION, { id: TASK_ID, statusId: "status_in_progress" });
  await leen(POST_COMMENT_MUTATION, {
    id: "cause",
    subject: { kind: "task", id: TASK_ID },
    body: "The WebKit trace shows why: the click is lost while the address form closes. `pointerup` arrives every time.",
    via: "Codex",
  });
}

async function openTask(page: Page) {
  await page.getByRole("tab", { name: "Tasks", exact: true }).click();
  await page.getByRole("link", { name: /Fix Safari pay click/ }).click();
  await expect(comments(page).first()).toBeVisible();
}

async function start(browser: Parameters<typeof startProjectAcceptance>[0]) {
  const fixture = await startProjectAcceptance(browser);
  try {
    await seed(fixture);
  } catch (error) {
    await fixture.dispose();
    throw error;
  }
  return fixture;
}

test("shows and writes the discussion of a Task as the boards draw it", async ({ browser }) => {
  test.setTimeout(180_000);
  const fixture = await start(browser);
  try {
    const page = await fixture.openMember();
    await openTask(page);

    // Threads and events stand in the order of their time, and replies one step in.
    const lines = activity(page).locator("ol > li");
    await expect(lines).toHaveText([
      /Mei created the Task/,
      /Only Safari 17 is affected.*Confirmed on 17\.2.*Leave a reply/s,
      /Leen moved from .* to In progress/,
      /Leen\s*via Codex.*The WebKit trace shows why.*Leave a reply/s,
    ]);
    const [first, reply] = await Promise.all([
      comments(page).nth(0).boundingBox(),
      comments(page).nth(1).boundingBox(),
    ]);
    expect(reply!.x - first!.x).toBe(28);

    // The page and its comments come in one frame.
    await page.goBack();
    await expect(page.getByRole("link", { name: /Fix Safari pay click/ })).toBeVisible();
    await page.evaluate(() => {
      new MutationObserver((_, observer) => {
        const column = document.querySelector('[data-slot="task-detail-view"]');
        if (!column) return;
        observer.disconnect();
        requestAnimationFrame(() => {
          const count = column.querySelectorAll('[data-slot="task-comment"]').length;
          document.documentElement.dataset.firstFrame = String(count);
        });
      }).observe(document.body, { childList: true, subtree: true });
    });
    await page.getByRole("link", { name: /Fix Safari pay click/ }).click();
    await expect(page.locator("html")).toHaveAttribute("data-first-frame", "3");
    await page.reload();
    await expect(comments(page)).toHaveCount(3);
    await captureProjectDesign(page, "web", "DeskTaskDetail", { state: "comments" }, ["wide"]);

    // The keys post, and do nothing else to the Task.
    await field(page).click();
    await page.keyboard.type("VoiceOver reads the label but not the price yet.");
    await captureProjectDesign(page, "web", "DeskTaskDetail", { state: "comment-writing" }, [
      "wide",
    ]);
    await page.keyboard.press(`${projectMod}+Enter`);
    await expect(texts(page).last()).toHaveText("VoiceOver reads the label but not the price yet.");
    await expect(field(page)).toHaveText("");
    await expect(page.getByRole("complementary", { name: "Properties" })).toContainText(
      "In progress",
    );

    // At 720px, in Chinese, nothing is cut off or wider than the page.
    await page.setViewportSize({ width: 720, height: 800 });
    await activity(page).getByRole("button", { name: REPLY }).first().click();
    await expect(field(page, REPLY)).toBeFocused();
    const chinese = "已在 **iPad** 上确认：地址表单打开时点击会丢失，关闭后恢复正常。".repeat(4);
    await page.keyboard.insertText(chinese);
    await activity(page).getByRole("button", { name: "Reply", exact: true }).click();
    await expect(comments(page)).toHaveCount(5);
    const scroller = page.locator('[data-slot="task-detail-scroll"]');
    expect(await scroller.evaluate((box) => box.scrollWidth - box.clientWidth)).toBe(0);
    for (const box of await comments(page).all()) {
      const { x, width } = (await box.boundingBox())!;
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x + width).toBeLessThanOrEqual(720);
    }
    if (process.env.SIGO_COMMENT_SHOTS)
      await page.screenshot({ path: `${process.env.SIGO_COMMENT_SHOTS}/narrow-chinese.png` });
  } finally {
    await fixture.dispose();
  }
});

test("two people talk live, and what is written offline arrives once", async ({ browser }) => {
  test.setTimeout(180_000);
  const fixture = await start(browser);
  try {
    const [leen, guest] = await Promise.all([fixture.openOwner(), fixture.openGuest()]);
    await Promise.all([openTask(leen), openTask(guest)]);

    // A Guest has the same list and fields.
    expect(await texts(guest).allTextContents()).toEqual(await texts(leen).allTextContents());
    await activity(guest).getByRole("button", { name: REPLY }).first().click();
    await expect(field(guest, REPLY)).toBeFocused();
    await guest.keyboard.type("I can test it on an iPad.");
    await guest.keyboard.press(`${projectMod}+Enter`);
    await expect(texts(leen).nth(2)).toHaveText("I can test it on an iPad.");
    await expect(comments(leen).nth(2)).toHaveAccessibleName("Comment by Guest observer");

    await leen.context().setOffline(true);
    await field(leen).click();
    await leen.keyboard.type("Written on the train");
    await leen.keyboard.press(`${projectMod}+Enter`);
    const waiting = comments(leen).last();
    await expect(waiting).toContainText("Written on the train");
    await expect(waiting.locator("time")).toHaveText("Sends when you are online");
    await expect(comments(guest)).toHaveCount(4);

    // Others go on meanwhile, and theirs is not doubled or lost either.
    await field(guest).click();
    await guest.keyboard.type("Works in Chrome");
    await guest.keyboard.press(`${projectMod}+Enter`);
    await leen.context().setOffline(false);
    for (const page of [guest, leen]) {
      await expect(comments(page)).toHaveCount(6, { timeout: 20_000 });
      await expect(texts(page).getByText("Written on the train")).toHaveCount(1);
      await expect(activity(page).getByText("Sends when you are online")).toHaveCount(0);
    }
    await expect(async () => {
      expect(await texts(leen).allTextContents()).toEqual(await texts(guest).allTextContents());
    }).toPass();
  } finally {
    await fixture.dispose();
  }
});
