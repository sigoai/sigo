import { expect, test, type Page } from "@playwright/test";

import { POST_COMMENT_MUTATION } from "../../contexts/comments/src/contract.ts";
import { CREATE_TASK_MUTATION } from "../../contexts/tasks/src/contract.ts";
import { createWorkspaceHttpClient } from "../../contexts/workspaces/src/client.ts";
import {
  projectMod,
  startProjectAcceptance,
  type ProjectAcceptance,
} from "./project-acceptance-fixture.ts";
import { captureProjectDesign } from "./project-design-shots.ts";

// Editing, deleting and bringing back comments of a Task (TaskActivity board, decision 0215, ADR-0112).

const TASK_ID = "pay-click";
const REPLY = "Leave a reply\u2026";
const FIRST = "Only Safari 17 is affected. Keep Chrome and Firefox unchanged.";
const ANSWER = "Confirmed on 17.2 as well. 17.1 is fine.";

const activity = (page: Page) => page.getByRole("region", { name: "Activity", exact: true });
const comments = (page: Page) => activity(page).getByRole("article");
const texts = (page: Page) => comments(page).locator(".sigo-rich-text");
const gone = (page: Page) => activity(page).getByText("Comment deleted", { exact: true });
const toast = (page: Page) => page.locator('[data-slot="task-toast"]');
const field = (page: Page, name: string) =>
  activity(page).getByRole("textbox", { name, exact: true });
const item = (page: Page, name: string) => page.getByRole("menuitem", { name, exact: true });

async function openMenu(page: Page, text: string) {
  // While a menu closes, the page behind it is still hidden from assistive technology.
  await expect(page.getByRole("menu")).toHaveCount(0);
  const comment = comments(page).filter({ hasText: text });
  await comment.hover();
  await comment.getByRole("button", { name: /^More actions/ }).click();
  await expect(page.getByRole("menuitem").first()).toBeVisible();
}

function client(fixture: ProjectAcceptance, sessionToken: string) {
  return createWorkspaceHttpClient({
    workspaceId: fixture.workspace.id,
    serviceOrigin: fixture.service.origin.origin,
    getToken: () => sessionToken,
  });
}

async function start(browser: Parameters<typeof startProjectAcceptance>[0]) {
  const fixture = await startProjectAcceptance(browser);
  try {
    const send = (token: string, type: string, payload: Record<string, unknown>) =>
      client(fixture, token).mutate({ mutationId: crypto.randomUUID(), type, payload });
    const { member, owner } = fixture;
    await send(member.sessionToken, CREATE_TASK_MUTATION, {
      id: TASK_ID,
      title: "Fix Safari pay click",
    });
    await send(member.sessionToken, POST_COMMENT_MUTATION, {
      id: "first",
      subject: { kind: "task", id: TASK_ID },
      body: FIRST,
    });
    await send(owner.sessionToken, POST_COMMENT_MUTATION, {
      id: "answer",
      threadId: "first",
      body: ANSWER,
    });
  } catch (error) {
    await fixture.dispose();
    throw error;
  }
  return fixture;
}

async function openTask(page: Page) {
  await page.getByRole("tab", { name: "Tasks", exact: true }).click();
  await page.getByRole("link", { name: /Fix Safari pay click/ }).click();
  await expect(comments(page).first()).toBeVisible();
}

test("edits one's own comment, and keeps the edit until it is saved", async ({ browser }) => {
  test.setTimeout(180_000);
  const fixture = await start(browser);
  try {
    const [mei, leen] = await Promise.all([fixture.openMember(), fixture.openOwner()]);
    await Promise.all([openTask(mei), openTask(leen)]);

    await comments(mei).first().hover();
    await captureProjectDesign(activity(mei), "web", "TaskActivity", { state: "hover" });

    // Nobody edits what someone else said, not even the Owner.
    await openMenu(leen, FIRST);
    await expect(item(leen, "Edit")).toHaveCount(0);
    await expect(item(leen, "Delete")).toBeVisible();
    await leen.keyboard.press("Escape");
    await openMenu(mei, ANSWER);
    await expect(mei.getByRole("menuitem")).toHaveText([
      "Copy link",
      "Copy text",
      "Resolve with this reply",
    ]);
    await mei.keyboard.press("Escape");

    await openMenu(mei, FIRST);
    await item(mei, "Edit").click();
    await expect(field(mei, "Edit comment")).toBeFocused();
    await mei.keyboard.type(" Safari 18 works.");
    await mei.reload();
    await expect(field(mei, "Edit comment")).toHaveText(`${FIRST} Safari 18 works.`);
    await expect(texts(leen).first()).toHaveText(FIRST);

    await field(mei, "Edit comment").press(`${projectMod}+Enter`);
    for (const person of [mei, leen]) {
      await expect(texts(person).first()).toHaveText(`${FIRST} Safari 18 works.`);
      await expect(comments(person).first().getByText("Edited", { exact: true })).toHaveAttribute(
        "title",
        "Edited just now",
      );
    }
    await mei.reload();
    await expect(texts(mei)).toHaveCount(2);
    await expect(field(mei, "Edit comment")).toHaveCount(0);
  } finally {
    await fixture.dispose();
  }
});

test("deletes at once for everyone, undoes it, and sends no deleted text again", async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const fixture = await start(browser);
  try {
    const [mei, leen] = await Promise.all([fixture.openMember(), fixture.openOwner()]);
    await Promise.all([openTask(mei), openTask(leen)]);

    // With the keys alone: open the menu, delete, undo.
    const more = comments(mei)
      .first()
      .getByRole("button", { name: /^More actions/ });
    await more.focus();
    await mei.keyboard.press("Enter");
    await expect(item(mei, "Edit")).toBeFocused();
    await mei.keyboard.press("End");
    await expect(item(mei, "Delete")).toBeFocused();
    await mei.keyboard.press("Enter");
    await expect(toast(mei)).toContainText("Comment deleted");
    for (const person of [mei, leen]) {
      await expect(gone(person)).toHaveCount(1);
      await expect(texts(person)).toHaveText([ANSWER]);
    }
    await mei.keyboard.press(`${projectMod}+z`);
    for (const person of [mei, leen]) await expect(texts(person)).toHaveText([FIRST, ANSWER]);

    // The Owner deletes what others said. When nobody says anything any more, the thread is gone.
    await openMenu(leen, FIRST);
    await item(leen, "Delete").click();
    await openMenu(leen, ANSWER);
    await item(leen, "Delete").click();
    for (const person of [mei, leen]) {
      await expect(comments(person)).toHaveCount(0);
      await expect(gone(person)).toHaveCount(0);
      await expect(activity(person).getByRole("button", { name: REPLY })).toHaveCount(0);
    }
    const outsider = client(fixture, fixture.member.sessionToken);
    const { seq } = await outsider.pull({ sinceSeq: 0 });
    for (let sinceSeq = 0; sinceSeq < seq; sinceSeq += 1)
      expect(JSON.stringify(await outsider.pull({ sinceSeq }))).not.toMatch(/Safari 17|17\.2/);

    await toast(leen).getByRole("button", { name: /^Undo/ }).click();
    for (const person of [mei, leen]) {
      await expect(texts(person)).toHaveText([ANSWER]);
      await expect(gone(person)).toHaveCount(1);
    }
  } finally {
    await fixture.dispose();
  }
});

test("delivers a reply that was written offline to a thread deleted meanwhile", async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const fixture = await start(browser);
  try {
    const [guest, leen] = await Promise.all([fixture.openGuest(), fixture.openOwner()]);
    await Promise.all([openTask(guest), openTask(leen)]);

    await guest.context().setOffline(true);
    await activity(guest).getByRole("button", { name: REPLY }).click();
    await expect(field(guest, REPLY)).toBeFocused();
    await guest.keyboard.type("I can test it on an iPad.");
    await guest.keyboard.press(`${projectMod}+Enter`);
    await expect(activity(guest).getByText("Sends when you are online")).toHaveCount(1);

    for (const text of [ANSWER, FIRST]) {
      await openMenu(leen, text);
      await item(leen, "Delete").click();
    }
    await expect(comments(leen)).toHaveCount(0);

    await guest.context().setOffline(false);
    for (const person of [leen, guest]) {
      await expect(texts(person)).toHaveText(["I can test it on an iPad."], { timeout: 20_000 });
      await expect(gone(person)).toHaveCount(1);
    }

    // It is the Guest's own, so they may take it back.
    await openMenu(guest, "iPad");
    await item(guest, "Delete").click();
    await expect(comments(leen)).toHaveCount(0);
    await guest.keyboard.press(`${projectMod}+z`);
    await expect(texts(leen)).toHaveText(["I can test it on an iPad."]);
  } finally {
    await fixture.dispose();
  }
});
