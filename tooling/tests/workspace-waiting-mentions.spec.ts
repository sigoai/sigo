import { expect, test, type Page } from "@playwright/test";

import { addWorkspaceMember } from "../../apps/server/test/workspaces.ts";
import { POST_COMMENT_MUTATION } from "../../contexts/comments/src/contract.ts";
import { CREATE_TASK_MUTATION, UPDATE_TASK_MUTATION } from "../../contexts/tasks/src/contract.ts";
import { createWorkspaceHttpClient } from "../../contexts/workspaces/src/client.ts";
import { workspaceSchema } from "../../contexts/workspaces/src/contract.ts";
import { startProjectAcceptance, type ProjectAcceptance } from "./project-acceptance-fixture.ts";
import { captureProjectDesign } from "./project-design-shots.ts";
import { openExplainers } from "./web-shell-page.ts";

// Somebody mentions the person: the red dot on Tasks and the card on its page (decision 0215, ADR-0112).

const icon = (page: Page) => page.getByRole("link", { name: /^Tasks/ });
const isLit = "Tasks, someone waits for you";
const card = (page: Page) => page.locator('[data-slot="waiting-mention"]');
const rows = (page: Page) => page.locator('[data-slot="task-row"]');

function sender(
  fixture: ProjectAcceptance,
  { sessionToken }: { readonly sessionToken: string },
  workspaceId = fixture.workspace.id,
) {
  const client = createWorkspaceHttpClient({
    workspaceId,
    serviceOrigin: fixture.service.origin.origin,
    getToken: () => sessionToken,
  });
  const send = (type: string, payload: Record<string, unknown>) =>
    client.mutate({ mutationId: crypto.randomUUID(), type, payload });
  return {
    task: (id: string, title: string) => send(CREATE_TASK_MUTATION, { id, title }),
    assign: (id: string, accountId: string | null) =>
      send(UPDATE_TASK_MUTATION, {
        id,
        assignee: accountId ? { kind: "member", accountId } : null,
      }),
    say: (id: string, taskId: string, body: string, more: object = {}) =>
      send(POST_COMMENT_MUTATION, { id, subject: { kind: "task", id: taskId }, body, ...more }),
  };
}

async function openTasks(page: Page) {
  await page.getByRole("tab", { name: "Tasks", exact: true }).click();
  await expect(rows(page).first()).toBeVisible();
}

/** Asks the account Inbox again, as coming back to the window does. */
async function comeBack(page: Page) {
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
}

test("a waiting card covers the Kanban controls behind it", async ({ browser }) => {
  const fixture = await startProjectAcceptance(browser);
  try {
    const mei = sender(fixture, fixture.member);
    await mei.task("apple", "Apple Pay on web checkout");
    await mei.assign("apple", fixture.owner.accountId);
    const page = await fixture.openOwner();
    await openTasks(page);
    await page.getByRole("radio", { name: "Kanban" }).click();
    // The first card's status button sits behind the notice in a short window.
    await page.setViewportSize({ width: 1100, height: 300 });
    const status = page.getByRole("region", { name: "Task Kanban" }).getByRole("button", {
      name: /^Status:/,
    });
    await expect(status).toBeVisible();
    await expect(card(page)).toHaveAccessibleName("Apple Pay on web checkout");
    const covered = await status.evaluate((button) => {
      const { x, y, width, height } = button.getBoundingClientRect();
      const hit = document.elementFromPoint(x + width / 2, y + height / 2);
      return !!hit?.closest('[data-slot="waiting-mention"]');
    });
    expect(covered).toBe(true);
    await card(page).getByRole("button", { name: "Later" }).click();
    await status.click({ trial: true });
  } finally {
    await fixture.dispose();
  }
});

test("an assignment lights Tasks and waits in one card until opened or withdrawn", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const fixture = await startProjectAcceptance(browser);
  try {
    const { owner, member } = fixture;
    const leen = sender(fixture, owner);
    const mei = sender(fixture, member);
    await leen.task("apple", "Apple Pay on web checkout");
    await leen.task("refund", "Refund flow");
    const page = await fixture.openOwner();
    await openTasks(page);
    await leen.assign("refund", owner.accountId);
    await expect(icon(page)).toHaveAccessibleName("Tasks");
    await expect(card(page)).toHaveCount(0);
    await mei.assign("apple", owner.accountId);
    await expect(icon(page)).toHaveAccessibleName(isLit);
    await expect(card(page)).toHaveCount(1);
    await expect(card(page)).toContainText("Mei gave you PAY-1");
    await captureProjectDesign(page, "web", "DeskWorkspaceWaiting", { state: "assignment" });
    await mei.assign("refund", member.accountId);
    await mei.assign("refund", owner.accountId);
    await expect(card(page)).toHaveCount(1);
    await card(page).getByRole("button", { name: "Open" }).click();
    await expect(page.getByRole("heading", { name: "Apple Pay on web checkout" })).toBeVisible();
    await expect(card(page)).toContainText("Mei gave you PAY-2");
    await mei.assign("refund", null);
    await expect(icon(page)).toHaveAccessibleName("Tasks");
    await expect(card(page)).toHaveCount(0);
  } finally {
    await fixture.dispose();
  }
});

test("a mention lights Tasks and waits in a card, until its Task is opened or answered", async ({
  browser,
}) => {
  test.setTimeout(150_000);
  const fixture = await startProjectAcceptance(browser);
  try {
    const { owner, member } = fixture;
    const you = `[@Leen](sigo://member/${owner.accountId})`;
    const leen = sender(fixture, owner);
    const mei = sender(fixture, member);
    await leen.task("click", "Fix Safari pay click");
    await leen.task("refund", "Refund flow for partial captures");
    await leen.task("apple", "Apple Pay on web checkout");
    const page = await fixture.openOwner();
    const other = await fixture.openOwner();
    const peer = await fixture.openMember();
    for (const each of [page, other, peer]) await openTasks(each);

    // What is only new has no dot and no card.
    await mei.say("plain", "apple", "It works in Safari 17.");
    await expect(page.getByRole("button", { name: "Updates, 1 new" })).toBeVisible();
    await expect(icon(page)).toHaveAccessibleName("Tasks");
    await expect(card(page)).toHaveCount(0);

    // Three wait, one of them the own agent. Each has its turn, the longest wait first.
    await mei.say("settled", "click", `${you} does that settle it for you?`);
    for (const each of [page, other]) {
      await expect(icon(each)).toHaveAccessibleName(isLit);
      await expect(card(each)).toHaveAccessibleName("Fix Safari pay click");
      await expect(card(each)).toContainText("Mei mentioned you in PAY-1");
      await expect(card(each)).toContainText("\u201c@Leen does that settle it for you?\u201d");
    }
    await captureProjectDesign(page, "web", "DeskWorkspaceWaiting", { state: "mention" }, ["wide"]);
    await leen.say("agent", "refund", `${you} partial refunds work`, { via: "Codex" });
    await mei.say("soon", "apple", `${you} and Apple Pay?`);
    await mei.say("again", "click", `${you} hello?`, { subject: undefined, threadId: "settled" });
    await expect(card(page)).toContainText("hello?");
    await expect(card(page)).toHaveAccessibleName("Fix Safari pay click");

    // `Later` closes the card here and leaves the dot.
    await card(page).getByRole("button", { name: "Later" }).click();
    await expect(card(page)).toHaveAccessibleName("Refund flow for partial captures");
    await expect(card(page)).toContainText("Leen via Codex mentioned you in PAY-2");
    await expect(card(page)).toBeFocused();
    await expect(card(other)).toHaveAccessibleName("Fix Safari pay click");
    await card(page).getByRole("button", { name: "Later" }).click();
    await card(page).getByRole("button", { name: "Later" }).click();
    await expect(card(page)).toHaveCount(0);
    await expect(icon(page)).toHaveAccessibleName(isLit);

    // Folded, the sidebar says it on its button, as for everything else that waits.
    await page.getByRole("button", { name: "Hide sidebar" }).click();
    await expect(
      page.getByRole("button", { name: "Show sidebar, something needs you" }),
    ).toBeVisible();
    await page.getByRole("button", { name: /^Show sidebar/ }).click();

    // Opening the Task settles it on every device.
    await card(other).getByRole("button", { name: "Open" }).click();
    await expect(other.getByRole("heading", { name: "Fix Safari pay click" })).toBeVisible();
    await expect(card(other)).toHaveAccessibleName("Refund flow for partial captures");
    await card(other).getByRole("button", { name: "Open" }).click();
    await expect(card(other)).toHaveAccessibleName("Apple Pay on web checkout");
    await expect(icon(page)).toHaveAccessibleName(isLit);

    // The card waits while somebody writes, and an answer settles the mention too.
    await leen.say("answer", "apple", "Next week", { subject: undefined, threadId: "soon" });
    for (const each of [page, other]) {
      await expect(icon(each)).toHaveAccessibleName("Tasks");
      await expect(card(each)).toHaveCount(0);
    }
    const field = other.getByRole("textbox", { name: "Add a comment" });
    await field.click();
    await mei.say("late", "click", `${you} one more thing`);
    await expect(icon(other)).toHaveAccessibleName(isLit);
    await expect(card(other)).toHaveCount(0);
    await field.press("Escape");
    await expect(card(other)).toContainText("one more thing");
    await expect(card(page)).toContainText("one more thing");
    // It never lies over what is read or written.
    const [end, start] = await Promise.all([
      other.locator("#workspace-content-panel").boundingBox(),
      card(other).boundingBox(),
    ]);
    expect((end?.y ?? Number.NaN) + (end?.height ?? 0)).toBeLessThanOrEqual(start?.y ?? 0);

    // Mei wrote it all and hears nothing of it.
    await expect(icon(peer)).toHaveAccessibleName("Tasks");
    await expect(card(peer)).toHaveCount(0);
  } finally {
    await fixture.dispose();
  }
});

test("a mention in a Workspace that is not open says where, and goes with it", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const fixture = await startProjectAcceptance(browser);
  try {
    const { owner, member, service } = fixture;
    const created = await service.fetch("/v1/workspaces", {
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
    const crit = workspaceSchema.parse(await created.json());
    await addWorkspaceMember(await service.d1(), crit.id, owner, { invitedBy: member });
    await sender(fixture, owner).task("click", "Fix Safari pay click");
    const mei = sender(fixture, member, crit.id);
    await mei.task("color", "Pick a color");
    const page = await fixture.openOwner();
    await openTasks(page);
    await expect(icon(page)).toHaveAccessibleName("Tasks");

    const you = `[@Leen](sigo://member/${owner.accountId})`;
    await mei.say("which", "color", `${you} red or blue?`);
    await expect(async () => {
      await comeBack(page);
      await expect(card(page)).toBeVisible({ timeout: 1_000 });
    }).toPass({ timeout: 20_000 });
    await expect(icon(page)).toHaveAccessibleName(isLit);
    await expect(card(page)).toContainText("Mei mentioned you in CRIT-1 · Design Crit");
    await card(page).getByRole("button", { name: "Open" }).click();
    await expect(page.getByRole("heading", { name: "Pick a color" })).toBeVisible();
    await expect(icon(page)).toHaveAccessibleName("Tasks");
    await expect(card(page)).toHaveCount(0);

    // It stays gone outside Workspaces, where only the account Inbox says who waits.
    await openExplainers(page);
    await expect(page.locator('[data-slot="workspaces-view"]')).toHaveCount(0);
    await comeBack(page);
    await expect(icon(page)).toHaveAccessibleName("Tasks");

    await mei.say("more", "color", `${you} or green?`);
    await expect(async () => {
      await comeBack(page);
      await expect(icon(page)).toHaveAccessibleName(isLit, { timeout: 1_000 });
    }).toPass({ timeout: 20_000 });
    const removed = await service.fetch(`/v1/workspaces/${crit.id}/members/${owner.accountId}`, {
      method: "DELETE",
      headers: {
        Authorization: `Bearer ${member.sessionToken}`,
        "Content-Type": "application/json",
      },
      body: "{}",
    });
    expect(removed.status).toBe(200);
    await expect(async () => {
      await comeBack(page);
      await expect(icon(page)).toHaveAccessibleName("Tasks", { timeout: 1_000 });
    }).toPass({ timeout: 20_000 });
  } finally {
    await fixture.dispose();
  }
});

test("a mention stays in sight in a Workspace that cannot say yet who waits", async ({
  browser,
}) => {
  test.setTimeout(90_000);
  const fixture = await startProjectAcceptance(browser);
  try {
    const { owner, member } = fixture;
    const mei = sender(fixture, member);
    await sender(fixture, owner).task("click", "Fix Safari pay click");
    await mei.say("which", "click", `[@Leen](sigo://member/${owner.accountId}) red or blue?`);

    const context = await browser.newContext({ reducedMotion: "reduce" });
    // The Service is there, but the Workspace never gets its rows.
    let isHeld = true;
    await context.routeWebSocket(/\/v1\/workspaces\/[^/]+\/sync(\?|$)/, (socket) => {
      if (!isHeld) socket.connectToServer();
    });
    const page = await fixture.signInOwner(context);
    await expect(async () => {
      await comeBack(page);
      await expect(icon(page)).toHaveAccessibleName(isLit, { timeout: 1_000 });
    }).toPass({ timeout: 20_000 });
    await expect(card(page)).toContainText("red or blue?");
    await comeBack(page);
    await expect(icon(page)).toHaveAccessibleName(isLit);
    await expect(card(page)).toHaveCount(1);

    isHeld = false;
    await page.reload();
    await card(page).getByRole("button", { name: "Open" }).click();
    await expect(
      page.getByRole("heading", { name: "Fix Safari pay click", level: 1 }),
    ).toBeVisible();
    await expect(icon(page)).toHaveAccessibleName("Tasks");
    await expect(card(page)).toHaveCount(0);
    await context.close();
  } finally {
    await fixture.dispose();
  }
});
