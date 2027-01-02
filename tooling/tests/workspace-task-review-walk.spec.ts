import { randomUUID } from "node:crypto";

import { expect, test, type Page } from "@playwright/test";

import { UPDATE_TASK_MUTATION } from "../../contexts/tasks/src/contract.ts";
import { CREATE_PROJECT_MUTATION } from "../../contexts/workspaces/src/project-contract.ts";
import { startProjectAcceptance } from "./project-acceptance-fixture.ts";
import { captureProjectDesign } from "./project-design-shots.ts";
import {
  card,
  deliveries,
  expectPictureFits,
  ITEMS,
  largePicture,
  PICTURE_IN_VIEWER,
  REPORT,
  result,
  settled,
  shots,
  step,
  TALL,
} from "./task-review-fixture.ts";

// One checklist and the way from one result to the next (Design Decision 0273): what only a real browser shows.

test.describe.configure({ timeout: 120_000 });

const editor = (page: Page) => page.getByRole("textbox", { name: "Description" });
const verdicts = (page: Page) =>
  editor(page)
    .locator("li")
    .evaluateAll((rows) => rows.map((row) => (row as HTMLElement).dataset["verdict"] ?? ""));
const ANSWERED = ["met", "met", "not_verified"];
const caretAfter = async (page: Page, text: string) => {
  await editor(page).getByText(text, { exact: true }).click();
  await page.keyboard.press("End");
};

test("a person goes from one result to the next until nothing waits", async ({ browser }) => {
  const fixture = await startProjectAcceptance(browser);
  try {
    const agent = await deliveries(fixture);
    const made = await browser.newPage();
    const { picture, recording } = await shots(made);
    await made.close();
    const files = [
      await agent.upload("safari-17.png", "image/png", picture),
      await agent.upload("tall.png", "image/png", largePicture(TALL.width, TALL.height)),
      await agent.upload("recording.webm", "video/webm", recording),
    ];
    for (const [id, title] of [
      ["notes", "\u5199\u53d1\u5e03\u8bf4\u660e"],
      ["retry", "Retry webhook deliveries with backoff"],
      ["pay", "Fix Safari pay click"],
    ] as const) {
      await agent.create(id, title);
      await agent.deliver(id, { files });
    }
    const page = await fixture.openOwner();
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByRole("tab", { name: "Tasks", exact: true }).click();
    await page.getByRole("link", { name: "Fix Safari pay click" }).click();
    await expect(step(page, "r1 waits for your review")).toBeFocused();
    await expect(card(page)).toContainText("1 not verified");

    await test.step("the card is one row, and the page ends 24px above it", async () => {
      await expect.poll(async () => (await card(page).boundingBox())?.height).toBe(56);
      const scroller = page.locator('[data-slot="task-detail-scroll"]');
      await scroller.evaluate((element) => element.scrollTo(0, element.scrollHeight));
      const end = await scroller.evaluate((element) =>
        Math.max(
          ...[...element.querySelectorAll('[data-slot="task-result"] ~ *')].map(
            (part) => part.getBoundingClientRect().bottom,
          ),
        ),
      );
      const top = (await card(page).boundingBox())?.y ?? 0;
      expect(Math.round(top - end)).toBe(24);
      await captureProjectDesign(page, "web", "DeskTaskDetail", { state: "review-scrolled" });
    });

    await test.step("the card never covers the line that is written", async () => {
      await page.setViewportSize({ width: 1440, height: 560 });
      const comment = page.getByRole("textbox", { name: "Add a comment" });
      await comment.click();
      for (let line = 0; line < 8; line += 1) {
        await page.keyboard.type("line");
        await page.keyboard.press("Enter");
      }
      const caretEnd = () =>
        comment.evaluate((element) => element.lastElementChild?.getBoundingClientRect().bottom);
      const cardTop = (await card(page).boundingBox())?.y ?? 0;
      await expect.poll(caretEnd).toBeLessThanOrEqual(cardTop);
      // Who scrolls away from the caret and presses something is not taken back to it.
      await page.mouse.move(700, 300);
      await page.mouse.wheel(0, -400);
      const scrollTop = () =>
        page.locator('[data-slot="task-detail-scroll"]').evaluate((element) => element.scrollTop);
      await expect.poll(async () => (await caretEnd()) ?? 0).toBeGreaterThan(cardTop);
      const before = await scrollTop();
      await page.mouse.down();
      await page.evaluate(() => new Promise((done) => setTimeout(done, 100)));
      await page.mouse.up();
      expect(await scrollTop()).toBe(before);
      await comment.click();
      await page.keyboard.press("ControlOrMeta+a");
      await page.keyboard.press("Backspace");
      await page.keyboard.press("Escape");
      await page.setViewportSize({ width: 1440, height: 900 });
    });

    await test.step("the viewer goes round all files and gives the focus back", async () => {
      const opener = result(page).getByRole("button", { name: "Open safari-17.png" });
      await opener.click();
      const viewer = page.getByRole("dialog");
      await expect(viewer).toHaveAccessibleName("safari-17.png");
      await expect(viewer).toContainText("1 / 3");
      await expect(viewer.getByRole("img", { name: "safari-17.png" })).toBeVisible();
      const box = await viewer.boundingBox();
      expect([box?.width, box?.height]).toEqual([1440, 900]);
      await captureProjectDesign(page, "web", "DeskTaskDetail", { state: "review-picture" });
      await page.keyboard.press("j");
      await page.keyboard.press("ControlOrMeta+Enter");
      await page.keyboard.press("ArrowLeft");
      await expect(viewer).toHaveAccessibleName("recording.webm");
      await expect(viewer.locator("video")).toBeVisible();
      await page.keyboard.press("ArrowRight");
      await page.keyboard.press("ArrowRight");
      await expect(viewer).toHaveAccessibleName("tall.png");
      await expectPictureFits(() => page.evaluate(PICTURE_IN_VIEWER), TALL);
      await page.keyboard.press("Escape");
      await expect(viewer).toHaveCount(0);
      await expect(opener).toBeFocused();
      await expect(step(page, "r1 waits for your review")).toBeVisible();
      await opener.click();
      // Beside the picture is the page behind it.
      await page.mouse.click(20, 450);
      await expect(viewer).toHaveCount(0);
    });

    await test.step("a second press of the shortcut answers nothing", async () => {
      await card(page).focus();
      await settled(page);
      await page.keyboard.press("ControlOrMeta+Enter");
      await page.keyboard.press("ControlOrMeta+Enter");
      await expect(step(page, "You accepted r1")).toBeFocused();
      // The list has it next as well, so `J` leads there too.
      await expect(card(page)).toContainText(/Next in review: PAY-2 Retry webhook.*Review nextJ/);
      // The card of Workspaces would ask for the same.
      await expect(page.locator('[data-slot="waiting-mention"]')).toHaveCount(0);
      await captureProjectDesign(page, "web", "DeskTaskDetail", { state: "review-accepted" });
      await settled(page);
      await page.keyboard.press("ControlOrMeta+Enter");
      await page.keyboard.press("ControlOrMeta+Enter");
      await expect(page.getByRole("heading", { name: "Retry webhook deliveries" })).toBeVisible();
      await expect(step(page, "r1 waits for your review")).toBeFocused();
      await settled(page);
      await expect.poll(async () => (await agent.task("pay")).delivery?.state).toBe("accepted");
      expect((await agent.task("retry")).delivery?.state).toBe("open");
    });

    await test.step("it goes on without a connection", async () => {
      await page.context().setOffline(true);
      await page.keyboard.press("ControlOrMeta+Enter");
      await expect(card(page)).toContainText(
        "It is sent when you are online. Next in review: PAY-1 \u5199\u53d1\u5e03\u8bf4\u660e",
      );
      await card(page).getByRole("button", { name: "Review next" }).click();
      await expect(
        page.getByRole("heading", { name: "\u5199\u53d1\u5e03\u8bf4\u660e" }),
      ).toBeVisible();
      await card(page).getByRole("button", { name: "Accept" }).click();
      await expect(card(page)).toContainText("Nothing else waits for your review");
      await page.context().setOffline(false);
      for (const id of ["retry", "notes"])
        await expect
          .poll(async () => (await agent.task(id)).delivery?.state, { timeout: 30_000 })
          .toBe("accepted");
      await expect(card(page)).not.toContainText("It is sent");
      await card(page).getByRole("button", { name: "All Tasks" }).click();
      await expect(page.getByRole("region", { name: "Task groups" })).toBeVisible();
    });
  } finally {
    await fixture.dispose();
  }
});

test("a round that is reviewed with its parent is one step of the walk", async ({ browser }) => {
  const fixture = await startProjectAcceptance(browser);
  try {
    const agent = await deliveries(fixture);
    await agent.create("webhooks", "Retry webhook deliveries with backoff");
    await agent.deliver("webhooks");
    await agent.create("checkout", "Safari checkout fixes", [ITEMS[0]]);
    await agent.create("click", "Fix Safari pay click", ITEMS, "checkout");
    await agent.create("errors", "Show an error when the window is blocked", [], "checkout");
    const round = await agent.start("checkout");
    await agent.deliver("click");
    await agent.deliver("errors", { findings: [] });

    const page = await fixture.openOwner();
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByRole("tab", { name: "Tasks", exact: true }).click();
    const asked = page.getByRole("img", { name: "Waits for your review" });

    await test.step("no result of a round that goes on is the next one", async () => {
      // The Inbox counts one: what belongs to the round is not asked about by itself.
      await expect(asked).toHaveCount(1);
      await page.getByRole("link", { name: "Retry webhook deliveries" }).click();
      await card(page).getByRole("button", { name: "Accept" }).click();
      await expect(card(page)).toContainText("Nothing else waits for your review");
      await card(page).getByRole("button", { name: "All Tasks" }).click();
      await expect(asked).toHaveCount(0);
    });

    await test.step("the whole is next, and what it settles is not", async () => {
      await agent.deliver("checkout", { findings: [REPORT.findings[0]] }, round);
      await agent.create("notes", "Write the release notes");
      await agent.deliver("notes");
      await expect(asked).toHaveCount(2);
      await page.getByRole("link", { name: "Safari checkout fixes" }).first().click();
      const says = "Accept also settles 2 sub-tasks. Not everything is met and verified in PAY-3.";
      await expect(card(page)).toContainText(says);
      for (const width of [1440, 720]) {
        await page.setViewportSize({ width, height: 900 });
        const line = card(page).getByText(says);
        // Every word is on the screen: the line wraps, and nothing of it is cut.
        await expect
          .poll(() =>
            line.evaluate(
              (element) =>
                element.scrollWidth <= element.clientWidth &&
                element.scrollHeight <= element.clientHeight,
            ),
          )
          .toBe(true);
      }
      await page.setViewportSize({ width: 1440, height: 900 });
      await settled(page);
      await page.context().setOffline(true);
      await card(page).focus();
      await page.keyboard.press("ControlOrMeta+Enter");
      await expect(card(page)).toContainText(
        "It is sent when you are online. Next in review: PAY-5 Write the release notes",
      );
      await page.context().setOffline(false);
      for (const id of ["checkout", "click", "errors"])
        await expect
          .poll(async () => (await agent.task(id)).delivery?.state, { timeout: 30_000 })
          .toBe("accepted");
      await settled(page);
      await card(page)
        .getByRole("button", { name: /^Review next/ })
        .click();
      await expect(page.getByRole("heading", { name: "Write the release notes" })).toBeVisible();
      await card(page).getByRole("button", { name: "Accept" }).click();
      await expect(card(page)).toContainText("Nothing else waits for your review");
    });
  } finally {
    await fixture.dispose();
  }
});

test("a Task beside its Project asks for the review alone", async ({ browser }) => {
  const fixture = await startProjectAcceptance(browser);
  try {
    const agent = await deliveries(fixture);
    const project = randomUUID();
    const send = (type: string, payload: object) =>
      fixture.client.mutate({ type, payload, mutationId: randomUUID() });
    await send(CREATE_PROJECT_MUTATION, { id: project, name: "Payments v2" });
    for (const [id, title] of [
      ["pay", "Fix Safari pay click"],
      ["retry", "Retry webhook deliveries with backoff"],
    ] as const) {
      await agent.create(id, title);
      await send(UPDATE_TASK_MUTATION, { id, projectId: project });
      await agent.deliver(id);
    }
    const page = await fixture.openOwner();
    const waiting = page.locator('[data-slot="waiting-mention"]');
    await page
      .getByRole("link", { name: /Payments v2/ })
      .first()
      .click();
    await expect(waiting).toContainText("The result waits for your review.");

    const panel = page.getByRole("complementary", { name: "Task", exact: true });
    await page.getByText("Fix Safari pay click").first().click();
    await expect(panel.getByRole("region", { name: "r1 waits for your review" })).toBeVisible();
    await expect(waiting).toHaveCount(0);
    await card(page).getByRole("button", { name: "Accept" }).click();
    await expect(card(page)).toContainText("Next in review: PAY-2 Retry webhook");
    await expect(waiting).toHaveCount(0);

    // Once the panel is closed, nobody asks any more but the card.
    await page.getByRole("button", { name: "Close Task" }).click();
    await expect(waiting).toContainText("Retry webhook deliveries");

    // The panel has no list to go back to.
    await page.getByText("Retry webhook deliveries with backoff").first().click();
    await settled(page);
    await card(page).getByRole("button", { name: "Accept" }).click();
    await expect(card(page)).toContainText("Nothing else waits for your review");
    await settled(page);
    await card(page).getByRole("button", { name: "Back to Project" }).click();
    await expect(panel).toHaveCount(0);
  } finally {
    await fixture.dispose();
  }
});

test("verdicts stand beside the text, which people go on to write together", async ({
  browser,
}) => {
  const fixture = await startProjectAcceptance(browser);
  try {
    const agent = await deliveries(fixture);
    await agent.create("pay", "Fix Safari pay click");
    await agent.deliver("pay");
    const open = async (page: Page) => {
      await page.getByRole("tab", { name: "Tasks", exact: true }).click();
      await page.getByRole("link", { name: "Fix Safari pay click" }).click();
      await expect.poll(() => verdicts(page)).toEqual(ANSWERED);
    };
    const page = await fixture.openOwner();
    await open(page);
    const member = await fixture.openMember();
    await open(member);
    const rows = editor(page).locator("li");

    await test.step("a tick is a fact of its own", async () => {
      await expect(rows.nth(2).getByRole("checkbox")).toBeVisible();
      await expect(rows.nth(0).locator("label")).toHaveCSS("opacity", "0");
      await rows.nth(0).hover();
      await expect(rows.nth(0).locator("label")).toHaveCSS("opacity", "1");
      await rows.nth(2).getByRole("checkbox").click();
      await expect(editor(member).locator("li").nth(2).getByRole("checkbox")).toBeChecked();
      await expect(editor(page)).toContainText("Checked by Claude Code in r1. 2 of 3 met");
      await captureProjectDesign(editor(page), "web", "TaskChecklist", { state: "ticked" });
    });

    await test.step("an input method writes beside the verdicts, and they stay", async () => {
      await caretAfter(
        page,
        "The pay button on the checkout page does not respond to clicks in Safari 17. Customers on Safari cannot pay.",
      );
      const keyboard = await page.context().newCDPSession(page);
      for (const text of ["zhi", "\u652f\u4ed8"])
        await keyboard.send("Input.imeSetComposition", {
          text,
          selectionStart: text.length,
          selectionEnd: text.length,
        });
      await keyboard.send("Input.insertText", { text: "\u652f\u4ed8" });
      await expect(editor(member)).toContainText("cannot pay.\u652f\u4ed8");
      expect(await verdicts(page)).toEqual(ANSWERED);
      // In a row of the checklist the words change, so the boxes are back while it is being composed.
      await caretAfter(page, ITEMS[1]);
      await keyboard.send("Input.imeSetComposition", {
        text: "ye",
        selectionStart: 2,
        selectionEnd: 2,
      });
      await expect.poll(() => verdicts(page)).toEqual(["", "", ""]);
      await keyboard.send("Input.imeSetComposition", {
        text: "\u4e5f",
        selectionStart: 1,
        selectionEnd: 1,
      });
      await keyboard.send("Input.insertText", { text: "\u4e5f" });
      await expect(rows.nth(1)).toContainText(`${ITEMS[1]}\u4e5f`);
      await expect(editor(member).locator("li").nth(1)).toContainText(`${ITEMS[1]}\u4e5f`);
      await expect.poll(() => verdicts(member)).toEqual(["", "", ""]);
      await expect(result(page).getByRole("note")).toContainText("The checklist was changed");
      await captureProjectDesign(page, "web", "DeskTaskDetail", { state: "review-list-changed" });
      await page.keyboard.press("Backspace");
      await expect.poll(() => verdicts(page)).toEqual(ANSWERED);
      await expect.poll(() => verdicts(member)).toEqual(ANSWERED);
      await expect(result(page).getByRole("list", { name: "Checklist" })).toHaveCount(0);
    });

    await test.step("nothing of it is in the document, and the keyboard goes through the rows", async () => {
      await caretAfter(page, ITEMS[0]);
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("End");
      await page.keyboard.type("!");
      await expect(rows.nth(1)).toContainText(`${ITEMS[1]}!`);
      await page.keyboard.press("Backspace");
      await expect
        .poll(async () => (await agent.task("pay")).descriptionMarkdown, { timeout: 15_000 })
        .toMatch(/- \[x\] VoiceOver reads the button label and the price$/);
      expect((await agent.task("pay")).descriptionMarkdown).not.toMatch(
        /verified|Checked by|120 ms/,
      );
    });

    await test.step("a Guest sees the ticks and no empty boxes, and after Accept nobody has them", async () => {
      const guest = await fixture.openGuest();
      await open(guest);
      const boxes = (of: Page) => editor(of).getByRole("checkbox").filter({ visible: true });
      await expect(boxes(guest)).toHaveCount(1);
      await rows.nth(0).hover();
      await card(page).getByRole("button", { name: "Accept" }).click();
      await expect(boxes(page)).toHaveCount(1);
      await expect(boxes(page)).toBeChecked();
    });
  } finally {
    await fixture.dispose();
  }
});
