import { expect, test, type Page } from "@playwright/test";

import {
  CREATE_MANY_TASKS_MUTATION,
  CREATE_TASK_MUTATION,
} from "../../contexts/tasks/src/contract.ts";
import { startProjectAcceptance } from "./project-acceptance-fixture.ts";

// Reading a Task on its page (DeskTaskDetail board, Design Decision 0273): what only a real browser lays out and scrolls.

test.describe.configure({ timeout: 90_000 });

const longTitle =
  "\u4fee\u590d Safari \u652f\u4ed8 - the pay button does nothing when the address form is still open and the card of a company is chosen";
const description = [
  "First paragraph.",
  "Second paragraph.",
  "## Done when",
  "- [ ] The pay window opens within 300 ms\n- [ ] \u6807\u9898\u548c\u4ef7\u683c",
  ...Array.from({ length: 30 }, (_, index) => `Line ${String(index + 1)}.`),
].join("\n\n");

const scroller = (page: Page) => page.locator('[data-slot="task-detail-scroll"]');
const scrollTop = (page: Page) => scroller(page).evaluate((element) => element.scrollTop);
const top = async (page: Page, selector: string) =>
  (await page.locator(selector).first().boundingBox())?.y;

/** Where an element stands once the page no longer moves it: a new width and the description settle in more than one step. */
async function settledTop(page: Page, selector: string) {
  let last: number | undefined;
  await expect
    .poll(
      async () => {
        const previous = last;
        last = await top(page, selector);
        return last !== undefined && last === previous;
      },
      { intervals: [200] },
    )
    .toBe(true);
  return last;
}

test("a Task reads as one page, keeps its facts in sight, and leads back to its place in the list", async ({
  browser,
}) => {
  const fixture = await startProjectAcceptance(browser);
  try {
    const mutate = (type: string, payload: object) =>
      fixture.client.mutate({ mutationId: crypto.randomUUID(), type, payload });
    await mutate(CREATE_MANY_TASKS_MUTATION, {
      tasks: Array.from({ length: 40 }, (_, index) => ({
        id: `n${String(index)}`,
        title: `Filler ${String(index)}`,
      })),
    });
    await mutate(CREATE_TASK_MUTATION, {
      id: "long",
      title: longTitle,
      statusId: "status_planned",
      priority: "urgent",
      assignee: null,
      dueDate: null,
      labelIds: [],
      descriptionSource: "markdown",
      descriptionMarkdown: description,
    });
    const page = await fixture.openMember();
    await page.setViewportSize({ width: 1440, height: 800 });
    await page.getByRole("tab", { name: "Tasks", exact: true }).click();
    const list = page.getByRole("region", { name: "Task groups" });
    const place = page.locator('[data-slot="task-place"]');

    await test.step("the title is edited without moving the page", async () => {
      await list.getByRole("link", { name: longTitle }).click();
      await expect(page.getByRole("heading", { name: "Done when" })).toBeVisible();
      for (const width of [1440, 1100, 720]) {
        await page.setViewportSize({ width, height: 800 });
        const before = await settledTop(page, ".ProseMirror");
        await page.locator('[data-slot="task-title-button"]').click();
        await expect(page.getByRole("textbox", { name: "Task title" })).toBeFocused();
        expect(await top(page, ".ProseMirror")).toBe(before);
        await page.keyboard.press("Escape");
      }
      await page.setViewportSize({ width: 1440, height: 800 });
    });

    await test.step("blocks stand apart as the decision says", async () => {
      const gaps = await page
        .locator('[data-slot="task-description-editor"] > *')
        .evaluateAll((blocks) =>
          blocks.slice(0, 4).map((block) => getComputedStyle(block).marginTop),
        );
      expect(gaps).toEqual(["0px", "12px", "28px", "10px"]);
    });

    await test.step("the page scrolls, the facts stay and the title joins the title row", async () => {
      const facts = '[data-slot="task-detail-properties"]';
      const before = await top(page, facts);
      await expect(page.locator('[data-slot="task-header-title"]')).toHaveCount(0);
      await page.mouse.move(700, 500);
      await page.mouse.wheel(0, 600);
      await expect(page.locator('[data-slot="task-header-title"]')).toHaveText(longTitle);
      expect(await top(page, facts)).toBe(before);
      // The wheel over the facts moves the same page.
      await page.mouse.move(1300, 400);
      await page.mouse.wheel(0, -200);
      await expect.poll(() => scrollTop(page)).toBe(400);
    });

    await test.step("J and K go through the list, and Back leads to it where it was", async () => {
      await page.goBack();
      await expect(list).toBeVisible();
      await page.mouse.move(800, 500);
      await page.mouse.wheel(0, 500);
      await expect.poll(() => list.evaluate((element) => element.scrollTop)).toBe(500);
      await list.getByRole("link", { name: /^PAY-\d+ Filler 20,/ }).click();
      const heading = page.getByRole("heading", { level: 1 });
      const opened = await heading.textContent();
      const first = await place.textContent();
      await page.keyboard.press("j");
      await expect(place).not.toHaveText(first ?? "");
      await page.keyboard.press("k");
      await expect(place).toHaveText(first ?? "");
      await page.getByRole("button", { name: "Next Task" }).click();
      await expect(page.getByRole("button", { name: "Next Task" })).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(heading).not.toHaveText(opened ?? "");
      await page.goBack();
      await expect.poll(() => list.evaluate((element) => element.scrollTop)).toBe(500);
    });

    await test.step("Back opens a Task where it was left", async () => {
      await list.evaluate((element) => element.scrollTo(0, 0));
      await list.getByRole("link", { name: longTitle }).click();
      await page.mouse.move(700, 500);
      await page.mouse.wheel(0, 500);
      await expect.poll(() => scrollTop(page)).toBe(500);
      await page.getByRole("button", { name: "Payments", exact: true }).last().click();
      await expect(list).toBeVisible();
      await page.goBack();
      await expect.poll(() => scrollTop(page)).toBe(500);
    });
  } finally {
    await fixture.dispose();
  }
});
