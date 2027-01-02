import { randomUUID } from "node:crypto";

import { expect, test, type Page } from "@playwright/test";

import { createEnvironment, link } from "../../apps/server/test/environments.ts";
import {
  CREATE_TASK_MUTATION,
  DECIDE_TASK_DELIVERY_MUTATION,
  DELIVER_TASK_MUTATION,
  GET_TASK_CONTEXT_QUERY,
  START_TASK_WORK_MUTATION,
  taskContextSchema,
  UPDATE_TASK_MUTATION,
} from "../../contexts/tasks/src/contract.ts";
import { startProjectAcceptance, type ProjectAcceptance } from "./project-acceptance-fixture.ts";
import { captureProjectDesign } from "./project-design-shots.ts";

// The review of a Task whose agent delivered (TaskResult and DeskTaskDetail boards, Design Decision 0067, ADR-0132). What
// the CLI sends is in cli-task-delivery.spec.ts, and who may decide is tested at the Service.

const COMPUTER = "MacBook Pro";
const ITEMS = [
  "The pay window opens within 300 ms in Safari 17",
  "Chrome and Firefox behave as before",
  "VoiceOver reads the button label and the price",
] as const;
const ABOUT =
  "The pay button on the checkout page does not respond to clicks in Safari 17. Customers on Safari cannot pay.";
const checklist = (items: readonly string[]) => items.map((item) => `- [ ] ${item}`).join("\n");

const REPORT = {
  summary:
    "The pay window opens as soon as the button is pressed. The click was lost while the address form closed, so the button now listens to `pointerup`.",
  findings: [
    { item: ITEMS[0], finding: "met", note: "120 ms at most in 20 tries." },
    { item: ITEMS[1], finding: "met", note: "" },
    { item: ITEMS[2], finding: "not_verified", note: "No device with VoiceOver was at hand." },
  ],
  checks: [
    { name: "pnpm test --project web", result: "passed" },
    { name: "ci-ok", result: "passed", url: "https://ci.example.test/runs/7" },
  ],
  pullRequest: "https://github.com/acme/checkout/pull/10812",
  files: [] as object[],
  source: {
    kind: "recorded",
    branch: "fix/safari-pay",
    commit: "3f9c2ab".padEnd(40, "0"),
    uncommitted: false,
    files: [
      { path: "src/pay/pay-button.tsx", kind: "modified", added: 38, removed: 12 },
      { path: "src/pay/pay-window.ts", kind: "modified", added: 21, removed: 9 },
      { path: "src/address/address-form.tsx", kind: "modified", added: 4, removed: 17 },
      { path: "tests/pay-button.safari.spec.ts", kind: "added", added: 61 },
      { path: "tests/pay-button.chrome.spec.ts", kind: "added", added: 18 },
      { path: "docs/pay-window.png", kind: "added" },
    ],
    totalFiles: 6,
    added: 142,
    removed: 38,
  },
};

const result = (page: Page) => page.getByRole("region", { name: /^Result/ });
const step = (page: Page, name: string | RegExp) => page.getByRole("region", { name, exact: true });
const card = (page: Page) => page.locator('[data-slot="task-review-card"]');
const field = (page: Page, revision: number) =>
  page.getByRole("textbox", { name: `What should change in r${String(revision)}?` });

/** The Service as the agents of the owner use it. */
async function deliveries(fixture: ProjectAcceptance) {
  const { client, service, owner, workspace } = fixture;
  const computer = createEnvironment();
  expect((await link(service, owner, computer, COMPUTER)).status).toBe(200);
  const send = (type: string, payload: object, mutationId: string = randomUUID()) =>
    client.mutate({ type, payload, mutationId });
  const create = (
    id: string,
    title: string,
    items: readonly string[] = ITEMS,
    parentTaskId: string | null = null,
  ) =>
    send(CREATE_TASK_MUTATION, {
      id,
      title,
      parentTaskId,
      // As the CLI writes it. The page has a room for it otherwise.
      descriptionSource: "markdown",
      descriptionMarkdown: items.length > 0 ? `${ABOUT}\n\n${checklist(items)}` : ABOUT,
      priority: "high",
      assignee: { kind: "member", accountId: owner.accountId },
    });
  const start = async (taskId: string) => {
    const workId = randomUUID();
    await send(
      START_TASK_WORK_MUTATION,
      { taskId, environmentId: computer.id, agentName: "Claude Code", startedAt: Date.now() },
      workId,
    );
    return workId;
  };
  const deliver = async (taskId: string, report: object = {}, begun?: string) => {
    const workId = begun ?? (await start(taskId));
    await send(DELIVER_TASK_MUTATION, {
      taskId,
      workId,
      environmentId: computer.id,
      ...REPORT,
      ...report,
    });
  };
  const decide = (taskId: string, revision: number, feedback: string) =>
    send(DECIDE_TASK_DELIVERY_MUTATION, {
      taskId,
      revision,
      decision: "changes_requested",
      feedback,
    });
  const assign = (id: string, accountId: string | null) =>
    send(UPDATE_TASK_MUTATION, {
      id,
      assignee: accountId ? { kind: "member", accountId } : null,
    });
  const upload = async (name: string, contentType: string, content: Buffer) => {
    const id = randomUUID();
    const url = new URL(`/v1/workspaces/${workspace.id}/attachments/${id}`, service.origin);
    const response = await fetch(url, {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${owner.sessionToken}`,
        "Content-Type": contentType,
        "X-Filename": name,
      },
      body: new Uint8Array(content),
    });
    expect(response.status).toBeLessThan(300);
    return { id, name, contentType, size: content.length };
  };
  const task = async (taskId: string) =>
    taskContextSchema.parse(
      (await client.query({ type: GET_TASK_CONTEXT_QUERY, payload: { taskId } })).result,
    ).task;
  return { create, start, deliver, decide, assign, upload, task };
}

/** A picture and a short recording that this browser can show. */
async function shots(page: Page) {
  await page.setContent(
    '<body style="margin:0;padding:24px;font:600 20px sans-serif">Checkout<p style="font:16px sans-serif">Total 24.00</p><button style="font:16px sans-serif;padding:12px 32px">Pay</button>',
  );
  const picture = await page.screenshot({ clip: { x: 0, y: 0, width: 480, height: 280 } });
  const recorded = await page.evaluate(async () => {
    const canvas = Object.assign(document.createElement("canvas"), { width: 320, height: 180 });
    const context = canvas.getContext("2d");
    const recorder = new MediaRecorder(canvas.captureStream(20), { mimeType: "video/webm" });
    const parts: Blob[] = [];
    recorder.addEventListener("dataavailable", ({ data }) => parts.push(data));
    const stopped = new Promise((done) => recorder.addEventListener("stop", done));
    recorder.start();
    for (let frame = 0; frame < 12; frame += 1) {
      if (context) context.fillStyle = `hsl(${String(frame * 30)} 60% 60%)`;
      context?.fillRect(0, 0, 320, 180);
      await new Promise((next) => setTimeout(next, 50));
    }
    recorder.stop();
    await stopped;
    return [...new Uint8Array(await new Blob(parts).arrayBuffer())];
  });
  return { picture, recording: Buffer.from(recorded) };
}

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
    await expect(review).toContainText("1 of 3 items is not verified. Accept includes it.");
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
      .getByRole("button", { name: /^r1 You asked for changes/ })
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
    await expect(card(page)).toHaveCount(0, { timeout: 30_000 });
    await expect(result(page)).toContainText("r5, accepted by you");
    await expect
      .poll(() => agent.task("pay"))
      .toMatchObject({
        statusId: "status_accepted",
        delivery: { revision: 5, state: "accepted" },
      });
    const activity = page.getByRole("region", { name: "Activity", exact: true });
    await expect(activity).toContainText("Claude Code delivered r5 on MacBook Pro");
    await expect(activity).toContainText("Leen accepted r5");
    await captureProjectDesign(page, "web", "DeskTaskDetail", { state: "review-accepted" });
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
    await expect(card(page)).toContainText(
      "1 of 6 items is not met, and 1 not verified. Accept includes them.",
    );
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
    await expect(waiting).toContainText("Claude Code delivered PAY-1");
    await above.getByRole("button", { name: "Open PAY-1" }).click();
    const review = step(page, "r1 waits for your review");
    await expect(review).toContainText(
      "Accept also settles 2 sub-tasks. Not everything is met and verified in PAY-2.",
    );
    await captureProjectDesign(page, "web", "DeskTaskDetail", { state: "review-includes" });
    await review.getByRole("button", { name: /^Accept/ }).click();
    await expect(card(page)).toHaveCount(0);
    for (const id of ["checkout", "click", "errors"])
      await expect
        .poll(() => agent.task(id))
        .toMatchObject({ statusId: "status_accepted", delivery: { state: "accepted" } });
    await expect(waiting).toHaveCount(0);
  } finally {
    await fixture.dispose();
  }
});
