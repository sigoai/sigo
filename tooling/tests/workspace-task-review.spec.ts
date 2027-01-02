import { expect, test, type Page } from "@playwright/test";

import { startProjectAcceptance } from "./project-acceptance-fixture.ts";
import { captureProjectDesign } from "./project-design-shots.ts";
import {
  card,
  COMPUTER,
  deliveries,
  field,
  ITEMS,
  REPORT,
  result,
  settled,
  shots,
  step,
} from "./task-review-fixture.ts";

// The review of a Task whose agent delivered (TaskResult and DeskTaskDetail boards, Design Decisions 0067 and 0273,
// ADR-0132). What the CLI sends is in cli-task-delivery.spec.ts, and who may decide is tested at the Service.

/** The whole result, which is higher than the page. */
async function captureResult(page: Page, state: string) {
  const before = page.viewportSize() ?? { width: 1440, height: 900 };
  await page.setViewportSize({ ...before, height: 1900 });
  await captureProjectDesign(result(page), "web", "TaskResult", { state });
  await page.setViewportSize(before);
}

async function openTask(page: Page, name: string) {
  await page.getByRole("tab", { name: "Tasks", exact: true }).click();
  await page.getByRole("link", { name }).click();
  await expect(result(page)).toBeVisible();
}

test("the person who has the Task reviews what an agent delivered", async ({ browser }) => {
  test.setTimeout(150_000);
  const fixture = await startProjectAcceptance(browser);
  try {
    const agent = await deliveries(fixture);
    const made = await browser.newPage();
    const { picture, recording } = await shots(made);
    await made.close();
    const files = await Promise.all([
      agent.upload("safari-17.png", "image/png", picture),
      agent.upload("chrome.png", "image/png", picture),
      agent.upload("recording.webm", "video/webm", recording),
    ]);
    await agent.create("pay", "Fix Safari pay click");
    await agent.deliver("pay", {
      summary: "The button now listens to `pointerup`, and shows a spinner while the window loads.",
    });
    await agent.decide("pay", 1, "The button jumps on a slow connection. Keep its width.");
    await agent.deliver("pay", { files });

    // In the lists: something waits for this person, and a card leads to it.
    const page = await fixture.openOwner();
    const waiting = page.locator('[data-slot="waiting-mention"]');
    await page.getByRole("tab", { name: "Tasks", exact: true }).click();
    const row = page.locator('[data-slot="task-row"]', { hasText: "Fix Safari pay click" });
    await expect(row.getByRole("img", { name: "Waits for your review" })).toBeVisible();
    await expect(waiting).toContainText("Claude Code delivered PAY-1");
    await captureProjectDesign(page, "web", "DeskWorkspaceWaiting", { state: "review" });
    await page
      .getByRole("navigation", { name: "Views" })
      .getByRole("button", { name: /^Updates/ })
      .click();
    await expect(row).toContainText("Claude Code delivered a result for your review");
    await captureProjectDesign(page, "web", "DeskTaskList", { state: "updates" });
    await waiting.getByRole("button", { name: "Open" }).click();

    const review = step(page, "r2 waits for your review");
    await expect(review).toContainText("1 not verified");
    await expect(waiting).toHaveCount(0);
    await expect(result(page).getByRole("button", { name: "Open safari-17.png" })).toBeEnabled();
    await captureProjectDesign(page, "web", "DeskTaskDetail", { state: "review" }, [
      "wide",
      "narrow",
    ]);
    await captureResult(page, "waiting");
    await result(page)
      .getByRole("button", { name: /^6 changed files/ })
      .click();
    await expect(result(page)).toContainText(`The changes themselves stay on ${COMPUTER}.`);
    await captureResult(page, "files");
    await result(page)
      .getByRole("button", { name: /^6 changed files/ })
      .click();
    await result(page)
      .getByRole("button", { name: /^r1 by Claude Code You asked for changes/ })
      .click();
    await expect(result(page)).toContainText("Keep its width.");
    await captureResult(page, "earlier");
    await result(page).getByRole("button", { name: /^r1/ }).click();
    await result(page).getByRole("button", { name: "Play recording.webm" }).click();
    const video = page.getByRole("dialog", { name: "recording.webm" }).locator("video");
    await expect.poll(() => video.evaluate((it: HTMLVideoElement) => it.readyState)).toBe(4);
    await page.keyboard.press("Escape");

    // Someone else has the Task, and then nobody. The mark and the question follow at once.
    const guest = await fixture.openGuest();
    await agent.assign("pay", fixture.member.accountId);
    await expect(step(page, "r2 waits for Mei\u2019s review")).toBeVisible();
    await captureProjectDesign(page, "web", "DeskTaskDetail", { state: "review-teammate" });
    await openTask(guest, "Fix Safari pay click");
    await expect(step(guest, "r2 waits for Mei\u2019s review")).toBeVisible();
    await expect(card(guest).getByRole("button")).toHaveCount(0);
    await agent.assign("pay", null);
    await expect(step(page, "Nobody is asked to review r2")).toBeVisible();
    await captureProjectDesign(page, "web", "DeskTaskDetail", { state: "review-unassigned" });
    await card(page)
      .getByRole("button", { name: /^Assign to me/ })
      .click();
    await expect(review).toBeVisible();

    // What is written is kept, and a decision that came too late comes back with the reason.
    await card(page)
      .getByRole("button", { name: /^Request changes/ })
      .click();
    const asked = "Keep the word Pay on the button. VoiceOver should read the price after it.";
    await field(page, 2).fill(asked);
    await captureProjectDesign(page, "web", "DeskTaskDetail", { state: "review-writing" });
    await page.reload();
    await expect(field(page, 2)).toHaveValue(asked);
    await settled(page);
    await page.context().setOffline(true);
    await field(page, 2).press("ControlOrMeta+Enter");
    await expect(step(page, "You asked for changes")).toContainText(
      "It is sent when you are online.",
    );
    await agent.deliver("pay", { files });
    await page.context().setOffline(false);
    await expect(field(page, 3)).toHaveValue(asked, { timeout: 30_000 });
    await expect(card(page).getByRole("alert")).toHaveText(
      "Not sent. r3 came in after r2. Look at it first.",
    );
    await captureProjectDesign(page, "web", "DeskTaskDetail", { state: "review-superseded" });
    await settled(page);
    await field(page, 3).press("ControlOrMeta+Enter");
    await expect(step(page, "You asked for changes")).toContainText(
      "The next agent that starts PAY-1",
    );
    await expect(result(page)).toContainText(asked);
    await captureProjectDesign(page, "web", "DeskTaskDetail", { state: "review-changes" });
    await captureResult(page, "changes");
    const begun = await agent.start("pay");
    await expect(card(page)).toHaveCount(0);
    await captureProjectDesign(page, "web", "DeskTaskDetail", { state: "review-working" });
    await agent.deliver("pay", { files }, begun);

    await expect(step(page, "r4 waits for your review")).toBeVisible();
    // Another agent delivers while the person looks at r4.
    await agent.deliver("pay", { files });
    await expect(step(page, "r5 came in after r4.")).toBeVisible();
    await captureProjectDesign(page, "web", "DeskTaskDetail", { state: "review-newer" });
    await card(page)
      .getByRole("button", { name: /^Show r5/ })
      .click();
    await expect(step(page, "r5 waits for your review")).toBeVisible();
    await page.context().setOffline(true);
    await card(page)
      .getByRole("button", { name: /^Accept/ })
      .click();
    await expect(step(page, "You accepted r5")).toContainText("It is sent when you are online.");
    await captureProjectDesign(page, "web", "DeskTaskDetail", { state: "review-offline" });
    await page.context().setOffline(false);
    await expect(step(page, "You accepted r5")).toHaveText(
      /Nothing else waits for your review.*All Tasks/,
      { timeout: 30_000 },
    );
    await expect(result(page)).toContainText("r5 by Claude Code, accepted by you");
    await expect
      .poll(() => agent.task("pay"))
      .toMatchObject({
        statusId: "status_accepted",
        delivery: { revision: 5, state: "accepted" },
      });
    const activity = page.getByRole("region", { name: "Activity", exact: true });
    await expect(activity).toContainText("Claude Code delivered r5 on MacBook Pro");
    await expect(activity).toContainText("Leen accepted r5");
    await captureProjectDesign(page, "web", "DeskTaskDetail", { state: "review-accepted-last" });
    await captureResult(page, "accepted");
  } finally {
    await fixture.dispose();
  }
});

test("a result says what it leaves open, whatever the report has in it", async ({ browser }) => {
  test.setTimeout(90_000);
  const fixture = await startProjectAcceptance(browser);
  try {
    const agent = await deliveries(fixture);
    const refunds = [
      "A partial capture is refunded in one step",
      "A refund is never larger than what was captured",
      "The ledger has one line for each refund",
      "A refund that was sent twice is made once",
      "Support can read who started a refund",
      "The merchant gets one email",
    ];
    await agent.create("refund", "Refund flow for partial captures", refunds);
    await agent.deliver("refund", {
      summary:
        "Refunds of partial captures work from the payment page and from the API.\n\nThe rounding of other currencies needs a decision: our bank rounds up, our ledger rounds to the nearest cent.",
      findings: refunds.map((item, index) =>
        index === 1
          ? {
              item,
              finding: "not_met",
              note: "It is for a capture in another currency, which is rounded up.",
            }
          : index === 4
            ? { item, finding: "not_verified", note: "Needs a support account." }
            : {
                item,
                finding: "met",
                note: index === 3 ? "Tried with the same key ten times at once." : "",
              },
      ),
      checks: [
        { name: "pnpm test", result: "passed" },
        { name: "pnpm check:ledger", result: "failed", url: "https://ci.example.test/runs/8" },
      ],
      source: { ...REPORT.source, uncommitted: true },
    });
    await agent.create("links", "Fix the links in the footer", []);
    await agent.deliver("links", {
      summary: "Updated the four links in the footer. I opened each of them.",
      findings: [],
      checks: [],
      pullRequest: null,
    });
    await agent.create("notes", "Write the release notes");
    await agent.deliver("notes", { source: { kind: "no_repository" } });

    const page = await fixture.openOwner();
    const back = () =>
      page
        .getByRole("navigation", { name: "Breadcrumb" })
        .getByRole("button", { name: "Payments" })
        .click();
    await openTask(page, "Refund flow for partial captures");
    await expect(card(page)).toContainText("1 not met, 1 not verified, 1 check failed");
    await expect(result(page)).toContainText("and changes that are not committed");
    await captureResult(page, "long");
    await back();
    await openTask(page, "Fix the links in the footer");
    await expect(result(page).getByRole("list", { name: "Checklist" })).toHaveCount(0);
    await captureResult(page, "bare");
    await back();
    await openTask(page, "Write the release notes");
    await expect(result(page)).toContainText(
      "Nothing: the agent did not work in a Git repository.",
    );
    await captureResult(page, "not-recorded");

    // Somebody edits the checklist after the report.
    await expect(result(page).getByRole("note")).toHaveCount(0);
    await page
      .getByRole("textbox", { name: /Description/ })
      .getByText(ITEMS[1], { exact: true })
      .click();
    await page.keyboard.press("End");
    await page.keyboard.type(" too");
    await expect(result(page).getByRole("note")).toHaveText(
      "The checklist was changed after this. These are the items that the agent was given.",
      { timeout: 20_000 },
    );
    await captureResult(page, "list-changed");
  } finally {
    await fixture.dispose();
  }
});

test("one round of work is reviewed once, with the Task above", async ({ browser }) => {
  test.setTimeout(90_000);
  const fixture = await startProjectAcceptance(browser);
  try {
    const agent = await deliveries(fixture);
    await agent.create("checkout", "Safari checkout fixes", [ITEMS[0]]);
    await agent.create("click", "Fix Safari pay click", ITEMS, "checkout");
    await agent.create("errors", "Show an error when the window is blocked", [], "checkout");
    const round = await agent.start("checkout");
    await agent.deliver("click");
    await agent.deliver("errors", { findings: [] });

    // Two results are in, and nobody is asked anything.
    const page = await fixture.openOwner();
    const waiting = page.locator('[data-slot="waiting-mention"]');
    await page.getByRole("tab", { name: "Tasks", exact: true }).click();
    await expect(
      page.locator('[data-slot="task-row"]', { hasText: "Show an error when the window" }),
    ).toBeVisible();
    await expect(page.getByRole("img", { name: "Waits for your review" })).toHaveCount(0);
    await expect(waiting).toHaveCount(0);
    await openTask(page, "Fix Safari pay click");
    const above = step(page, "r1 is reviewed with PAY-1");
    await expect(above).toContainText("PAY-1 is still being worked on.");
    await expect(above.getByRole("button", { name: /^Accept/ })).toHaveCount(0);
    await captureProjectDesign(page, "web", "DeskTaskDetail", { state: "review-above" });

    // The whole is delivered: one question, and one answer for all of it.
    await agent.deliver("checkout", { findings: [REPORT.findings[0]] }, round);
    await expect(above).toContainText("PAY-1 has its result now.");
    await captureProjectDesign(page, "web", "DeskTaskDetail", { state: "review-above-ready" });
    // The page leads there itself, so no second card asks (Design Decision 0273).
    await expect(waiting).toHaveCount(0);
    await above.getByRole("button", { name: "Open PAY-1" }).click();
    const review = step(page, "r1 waits for your review");
    await expect(review).toContainText(
      "Accept also settles 2 sub-tasks. Not everything is met and verified in PAY-2.",
    );
    await captureProjectDesign(page, "web", "DeskTaskDetail", { state: "review-includes" });
    await settled(page);
    await review.getByRole("button", { name: /^Accept/ }).click();
    await expect(card(page)).toContainText("Nothing else waits for your review");
    for (const id of ["checkout", "click", "errors"])
      await expect
        .poll(() => agent.task(id))
        .toMatchObject({ statusId: "status_accepted", delivery: { state: "accepted" } });
    await expect(waiting).toHaveCount(0);
  } finally {
    await fixture.dispose();
  }
});
