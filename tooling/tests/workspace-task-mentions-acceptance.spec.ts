import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

import { expect, test, type Locator, type Page } from "@playwright/test";

import { CREATE_TASK_MUTATION, UPDATE_TASK_MUTATION } from "../../contexts/tasks/src/contract.ts";
import { createWorkspaceHttpClient } from "../../contexts/workspaces/src/client.ts";
import {
  projectMod,
  startProjectAcceptance,
  type ProjectAcceptance,
} from "./project-acceptance-fixture.ts";
import { placeIcon, workspacePageRow } from "./web-shell-page.ts";

// The second and third stage of Task comments as a whole (decision 0215, ADR-0112, ADR-0113): what a comment can hold,
// and how somebody who is named learns of it and is done with it. The parts have specs of their own beside this one.

const CLICK = "Fix Safari pay click";
const APPLE = "Apple Pay on web checkout";
const REFUND = "Refund flow";
const REPLY = "Leave a reply\u2026";

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

const axeSource = readFileSync(
  createRequire(import.meta.url).resolve("axe-core/axe.min.js"),
  "utf8",
);

const activity = (page: Page) => page.getByRole("region", { name: "Activity", exact: true });
const comments = (page: Page) => activity(page).getByRole("article");
const texts = (page: Page) => comments(page).locator(".sigo-rich-text");
const field = (page: Page, name = "Add a comment") =>
  activity(page).getByRole("textbox", { name, exact: true });
const newLine = (page: Page) =>
  activity(page).getByRole("separator", { name: "New since you were here" });
const rows = (page: Page) => page.locator('[data-slot="task-row"]');
const updatesTab = (page: Page) =>
  page.getByRole("navigation", { name: "Views" }).getByRole("button", { name: /^Updates/ });

const groups = (page: Page) =>
  page.getByRole("region", { name: "Payments Tasks" }).getByRole("heading", { level: 2 });

async function openTasks(page: Page) {
  // In a narrow window the list is folded, and the title row has the pages.
  const names = page.getByRole("button", { name: /, other pages of Payments$/ });
  await expect(workspacePageRow(page, "Tasks").or(names)).toBeVisible();
  if (await names.isVisible()) {
    await names.click();
    await page.getByRole("menuitemradio", { name: "Tasks", exact: true }).click();
  } else {
    await workspacePageRow(page, "Tasks").click();
  }
  await expect(rows(page)).toHaveCount(3);
}

async function openTask(page: Page, title: string) {
  await page.getByRole("link", { name: new RegExp(title) }).click();
  await expect(field(page)).toBeVisible();
}

/** Types an `@` or a `#`, and takes the first that is offered for the letters after it. */
async function insert(page: Page, typed: string, offered: RegExp) {
  await page.keyboard.type(typed);
  await expect(page.getByRole("option")).toHaveText([offered]);
  await page.keyboard.press("Enter");
}

const post = (page: Page) => page.keyboard.press(`${projectMod}+Enter`);

/** Nothing is wider than its part of the page, and a screen reader finds a name and enough contrast everywhere. */
async function expectFitsAndIsNamed(box: Locator) {
  const width = await box.evaluate((element) => element.scrollWidth - element.clientWidth);
  expect(width).toBe(0);
  await box.page().evaluate(axeSource);
  const violations = await box.evaluate(async (element) => {
    const axe = Reflect.get(window, "axe") as typeof import("axe-core");
    const found = await axe.run(element, { runOnly: ["wcag2a", "wcag2aa"] });
    return found.violations.map(({ id, nodes }) => ({
      id,
      html: nodes.map(({ html, failureSummary }) => [html, failureSummary]),
    }));
  });
  expect(violations).toEqual([]);
}

async function withTasks(
  browser: Parameters<typeof startProjectAcceptance>[0],
  run: (
    fixture: ProjectAcceptance,
    send: (type: string, payload: Record<string, unknown>) => Promise<unknown>,
  ) => Promise<void>,
) {
  const fixture = await startProjectAcceptance(browser);
  try {
    const sender = (token: string) => {
      const client = createWorkspaceHttpClient({
        workspaceId: fixture.workspace.id,
        serviceOrigin: fixture.service.origin.origin,
        getToken: () => token,
      });
      return (type: string, payload: Record<string, unknown>) =>
        client.mutate({ mutationId: crypto.randomUUID(), type, payload });
    };
    const leen = sender(fixture.owner.sessionToken);
    await leen(CREATE_TASK_MUTATION, { id: "click", title: CLICK });
    await leen(CREATE_TASK_MUTATION, { id: "apple", title: APPLE });
    await leen(CREATE_TASK_MUTATION, { id: "refund", title: REFUND });
    await run(fixture, sender(fixture.member.sessionToken));
  } finally {
    await fixture.dispose();
  }
}

test("one comment names a person, links a Task, carries files, and is answered", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  await withTasks(browser, async (fixture) => {
    const leen = await fixture.openOwner();
    await openTasks(leen);
    await openTask(leen, CLICK);
    const mei = await fixture.openMember();
    await openTasks(mei);
    await openTask(mei, REFUND);

    // Leen writes in Chinese, with everything that a comment can hold.
    await field(leen).click();
    await insert(leen, "@m", /^Mei|Mei$/);
    await leen.keyboard.insertText("客户在 iPad 上点击付款没有反应，退款流程见");
    await insert(leen, " #ref", /PAY-3.*Refund flow/);
    await activity(leen)
      .locator('input[type="file"]')
      .setInputFiles([
        { name: "ipad.png", mimeType: "image/png", buffer: PNG },
        { name: "录屏.zip", mimeType: "application/zip", buffer: Buffer.from("trace") },
      ]);
    await expect(activity(leen).getByRole("button", { name: /^Remove / })).toHaveCount(2);
    await expect(activity(leen).getByRole("progressbar")).toHaveCount(0);
    await field(leen).click();
    await post(leen);

    // The linked Task leads Mei to it. In a narrow window she sees the image and saves the file.
    await mei.setViewportSize({ width: 720, height: 800 });
    const mentioned = activity(mei).locator('[data-event-kind="mentioned"]');
    await expect(mentioned).toContainText("Mentioned in PAY-1 by Leen");
    await mentioned.getByRole("link", { name: "PAY-1" }).click();
    const said = comments(mei).first();
    await expect(said).toContainText("@Mei");
    await expect(said).toContainText("客户在 iPad 上点击付款没有反应");
    await expect(said.getByRole("link", { name: /^PAY-3 Refund flow/ })).toBeVisible();
    await expect(said.getByRole("button", { name: "Open ipad.png", exact: true })).toBeEnabled();
    const download = mei.waitForEvent("download");
    await said.getByRole("button", { name: /^Download 录屏\.zip/ }).click();
    const saved = await download;
    expect(saved.suggestedFilename()).toBe("录屏.zip");
    expect(readFileSync(await saved.path(), "utf8")).toBe("trace");

    // She answers with an emoji, and with words.
    await said.hover();
    await said.getByRole("button", { name: /^React to/ }).click();
    await mei.getByRole("menuitemcheckbox", { name: "Thumbs up" }).click();
    await expect(
      comments(leen).first().getByRole("group", { name: "Reactions" }).getByRole("button"),
    ).toHaveAccessibleName("👍 1: Mei");
    await activity(mei).getByRole("button", { name: REPLY }).click();
    await expect(field(mei, REPLY)).toBeFocused();
    await insert(mei, "@le", /Leen/);
    await mei.keyboard.type("on it");
    await post(mei);
    await expect(texts(leen).last()).toHaveText("@Leen on it");
    await expectFitsAndIsNamed(mei.locator('[data-slot="task-detail-scroll"]'));

    // All of it is there after a new start.
    await leen.reload();
    await expect(comments(leen)).toHaveCount(2);
    await expect(comments(leen).first().getByRole("button", { name: "👍 1: Mei" })).toBeVisible();
    await expect(
      comments(leen)
        .first()
        .getByRole("button", { name: /ipad\.png/ }),
    ).toBeEnabled();
  });
});

test("a mention reaches every device once, is read on all of them, and nobody else learns of it", async ({
  browser,
}) => {
  test.setTimeout(150_000);
  await withTasks(browser, async (fixture, meiSends) => {
    const mei = await fixture.openMember();
    const received: string[] = [];
    mei.on("websocket", (socket) =>
      socket.on("framereceived", ({ payload }) => received.push(payload.toString())),
    );
    mei.on("response", async (response) => {
      if (response.url().includes("/v1/"))
        received.push(await response.text().catch(() => "no body"));
    });
    await mei.reload();
    await openTasks(mei);
    await openTask(mei, CLICK);
    const desk = await fixture.openOwner();
    const laptop = await fixture.openOwner();
    await laptop.setViewportSize({ width: 720, height: 800 });
    for (const page of [desk, laptop]) await openTasks(page);

    // Mei asks Leen. Both devices say so.
    await field(mei).click();
    await insert(mei, "@le", /Leen/);
    await mei.keyboard.insertText("可以合并了吗？");
    await post(mei);
    await expect(updatesTab(desk)).toHaveAccessibleName("Updates, 1 new");
    await updatesTab(desk).click();
    // A narrow window has no room for that tab or for the list. The icon and the button that lead there say it.
    await expect(placeIcon(laptop, "Workspaces")).toHaveAccessibleName("Workspaces, 1 needs you");
    await laptop.getByRole("button", { name: "More Views, 1 new" }).click();
    await laptop.getByRole("menuitem", { name: "Updates, 1 new" }).click();
    for (const page of [desk, laptop]) {
      await expect(groups(page)).toHaveText(["Mentions you1"]);
      await expect(rows(page)).toContainText([`${CLICK}Mei: @Leen 可以合并了吗？`]);
    }
    await expectFitsAndIsNamed(laptop.getByRole("region", { name: "Task groups" }));
    await expectFitsAndIsNamed(laptop.locator('[data-slot="waiting-mention"]'));

    // The laptop loses its connection. At the desk Leen reads it, with the keys alone.
    await laptop.context().setOffline(true);
    await desk.keyboard.press("j");
    await desk.keyboard.press("Enter");
    await expect(newLine(desk)).toBeInViewport();
    await desk.goBack();
    await expect(desk.getByRole("heading", { name: "Nothing new" })).toBeVisible();
    await expect(updatesTab(laptop)).toHaveAccessibleName("Updates, 1 new");

    // Meanwhile more happens, and one of the new things is read at the desk as well.
    await field(mei).click();
    await mei.keyboard.type("The build is green.");
    await post(mei);
    await expect(texts(mei)).toHaveCount(2);
    await meiSends(UPDATE_TASK_MUTATION, { id: "apple", statusId: "status_in_progress" });
    await mei.goBack();
    await openTask(mei, REFUND);
    await field(mei).click();
    await insert(mei, "@le", /Leen/);
    await mei.keyboard.type("and this one?");
    await post(mei);
    await expect(updatesTab(desk)).toHaveAccessibleName("Updates, 3 new");
    await desk.getByRole("link", { name: new RegExp(APPLE) }).click();
    await expect(field(desk)).toBeVisible();
    await desk.goBack();
    await expect(updatesTab(desk)).toHaveAccessibleName("Updates, 2 new");
    await expect(updatesTab(laptop)).toHaveAccessibleName("Updates, 1 new");

    // Back online, the laptop has what is still new, once, and nothing that was read at the desk.
    await laptop.context().setOffline(false);
    await expect(updatesTab(laptop)).toHaveAccessibleName("Updates, 2 new", { timeout: 20_000 });
    for (const page of [desk, laptop]) {
      await expect(groups(page)).toHaveText(["Mentions you1", "New1"]);
      await expect(rows(page)).toContainText([
        `${REFUND}Mei: @Leen and this one?`,
        `${CLICK}Mei: The build is green.`,
      ]);
    }
    await laptop.getByRole("link", { name: new RegExp(CLICK) }).click();
    await expect(texts(laptop)).toHaveText(["@Leen 可以合并了吗？", "The build is green."]);
    const [asked, line, green] = await Promise.all(
      [texts(laptop).first(), newLine(laptop), texts(laptop).last()].map(
        async (part) => (await part.boundingBox())?.y ?? Number.NaN,
      ),
    );
    expect(line).toBeGreaterThan(asked!);
    expect(line).toBeLessThan(green!);
    await laptop.goBack();
    for (const page of [desk, laptop])
      await expect(updatesTab(page)).toHaveAccessibleName("Updates, 1 new");

    // Nothing that the Service sent to Mei says what is new for Leen, or what Leen has read.
    await expect(updatesTab(mei)).toHaveCount(0);
    const all = received.join("\n");
    expect(all).toContain("可以合并了吗？");
    for (const word of ["task_updates", "mentionedAt", "firstCommentId", "through"])
      expect(all).not.toContain(word);

    // The answer ends it, on both devices and after a new start.
    await laptop.getByRole("link", { name: new RegExp(REFUND) }).click();
    await activity(laptop).getByRole("button", { name: REPLY }).click();
    await expect(field(laptop, REPLY)).toBeFocused();
    await laptop.keyboard.type("Yes, go.");
    await post(laptop);
    await expect(texts(mei).last()).toHaveText("Yes, go.");
    await laptop.goBack();
    for (const page of [desk, laptop]) {
      await expect(page.getByRole("heading", { name: "Nothing new" })).toBeVisible();
      await page.reload();
      await expect(
        rows(page)
          .or(page.getByRole("heading", { name: "Nothing new" }))
          .first(),
      ).toBeVisible();
      await expect(updatesTab(page)).toHaveText("Updates");
    }
  });
});
