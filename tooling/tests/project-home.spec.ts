import { expect, test, type Page } from "@playwright/test";

import { createEnvironment, link } from "../../apps/server/test/environments.ts";
import { workspaceDocumentListItemSchema } from "../../contexts/documents/src/contract.ts";
import { taskRowSchema } from "../../contexts/tasks/src/contract.ts";
import {
  projectLinkReference,
  projectMutationResultSchema,
  projectOutcomeSchema,
  projectEvidenceSchema,
  workspaceProjectSchema,
} from "../../contexts/workspaces/src/contract.ts";
import { recordDesignShot } from "./design-shot.ts";
import {
  createProject,
  openProjectActivity,
  projectRow,
  startProjectAcceptance,
} from "./project-acceptance-fixture.ts";

async function homeShot(page: Page, state: string, width = "wide") {
  for (const theme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: theme });
    await expect(page.locator("html")).toHaveClass(
      theme === "dark" ? /\bdark\b/ : /^(?!.*\bdark\b)/,
    );
    await recordDesignShot(page, {
      board: "DeskProjectHome",
      state: { state, width, pinned: "false", text: "100" },
      theme,
    });
  }
  await page.emulateMedia({ colorScheme: "light" });
}

async function smallHomeShot(page: Page, state: "byHand" | "unsorted") {
  if (!process.env.SIGO_DESIGN_SHOTS) return;
  const viewport = page.viewportSize();
  if (!viewport) throw new Error("Expected a Project viewport.");
  const about = page.getByRole("complementary", { name: "About this Project" });
  await expect(about).toBeVisible();
  // The default About panel follows the viewport. Opening a Task sets it explicitly.
  if (state === "unsorted") {
    await button(page, "Close About").click();
    await expect(page.locator('[data-slot="task-toast"]')).toHaveCount(0, { timeout: 9_000 });
  }
  try {
    await page.setViewportSize({ ...viewport, width: 720 });
    await expect(about).toHaveCount(0);
    await homeShot(page, state, "small");
  } finally {
    await page.setViewportSize(viewport);
    if (state === "unsorted") await button(page, "About").click();
    await expect(about).toBeVisible();
  }
}

function button(page: Page, name: string) {
  return page.getByRole("button", { name, exact: true });
}

async function enter(page: Page, label: string, value: string) {
  const field = page.getByRole("textbox", { name: label, exact: true });
  await field.fill(value);
  await field.press("Enter");
}

async function outcomeAction(page: Page, sentence: string, action: string) {
  await button(page, `Outcome actions: ${sentence}`).click();
  await page.getByRole("menuitem", { name: action, exact: true }).click();
}

async function moveTask(page: Page, title: string, outcome: string) {
  await button(page, `Task actions: ${title}`).click();
  await page.getByRole("menuitem", { name: "Move to..." }).hover();
  await page.getByRole("menuitem", { name: outcome, exact: true }).click();
}

async function readWrittenProject(
  fixture: Awaited<ReturnType<typeof startProjectAcceptance>>,
  name: string,
) {
  const snapshot = await fixture.client.pull({ sinceSeq: 0 });
  if (snapshot.mode !== "snapshot") throw new Error("Expected a Workspace snapshot.");
  const rows = (collection: string) =>
    snapshot.collections.find((entry) => entry.collection === collection)?.items ?? [];
  const project = rows("projects")
    .map((row) => workspaceProjectSchema.parse(row))
    .find((row) => row.name === name);
  if (!project) return;
  const outcomes = rows("project_outcomes")
    .map((row) => projectOutcomeSchema.parse(row))
    .filter((row) => row.projectId === project.id && row.deletedAt === null);
  const tasks = rows("tasks")
    .map((row) => taskRowSchema.parse(row))
    .filter((row) => row.projectId === project.id && row.deletedAt === null);
  const documents = rows("documents")
    .map((row) => workspaceDocumentListItemSchema.parse(row))
    .filter((row) => row.projectId === project.id && row.deletedAt === null);
  const evidence = rows("project_evidence")
    .map((row) => projectEvidenceSchema.parse(row))
    .filter((row) => row.projectId === project.id);
  return {
    project,
    outcomes: outcomes.map((row) => ({
      sentence: row.sentence,
      metBy: row.metBy,
      metAt: row.metAt,
      tasks: tasks.filter((task) => task.outcomeId === row.id).map((task) => task.title),
      documents: evidence
        .filter((item) => item.kind === "document" && item.outcomeId === row.id)
        .map(
          (item) =>
            item.kind === "document" && documents.find((doc) => doc.id === item.documentId)?.title,
        ),
    })),
    taskCount: tasks.length,
    evidenceCount: evidence.length,
  };
}

test("A Member writes a Project by hand from New Project to Finish Project", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const fixture = await startProjectAcceptance(browser);
  try {
    const page = await fixture.openMember();
    const name = "Receipts reach every shop";
    const goal = "Every shop can download a receipt. Refunds show the original payment.";
    const document = "Receipt checks";
    const first = "Every payment has a receipt";
    const second = "Refunds show the original payment";
    await createProject(page, name);
    await expect(button(page, "Lead: Mei")).toBeVisible();
    await page.getByRole("button", { name: /^Edit Goal/ }).click();
    await enter(page, "Goal", goal);
    await expect(page.getByText(goal, { exact: true })).toBeVisible();
    await button(page, "New Document").click();
    await page.getByRole("textbox", { name: "Document title" }).fill(document);
    await button(page, "Create Document").click();
    await expect(page.getByRole("link", { name: document })).toBeVisible();
    for (const [sentence, title] of [
      [first, "Check receipt downloads"],
      [second, "Verify refund references"],
    ] as const) {
      await button(page, "Add outcome").click();
      await enter(page, "Outcome", sentence);
      const group = page.getByRole("region", { name: sentence });
      await group.getByRole("button", { name: "Add Task", exact: true }).click();
      await enter(page, "Task title", title);
      await expect(group.getByRole("button", { name: title, exact: true })).toBeVisible();
    }
    await expect(page.getByText("0 of 2 outcomes met")).toBeVisible();
    await expect(page.getByText("Not sorted yet")).toHaveCount(0);
    await outcomeAction(page, first, "Add evidence...");
    const dialog = page.getByRole("dialog", { name: "Add evidence" });
    await dialog.getByLabel("Evidence type").selectOption("document");
    await dialog.getByLabel("Document", { exact: true }).selectOption({ label: document });
    await button(page, "Add evidence").click();
    const evidence = page
      .getByRole("list", { name: "Evidence" })
      .getByRole("link", { name: document });
    await expect(evidence).toBeVisible();
    await outcomeAction(page, first, "Mark as met");
    await expect(page.getByText("1 of 2 outcomes met")).toBeVisible();
    await expect(button(page, "Finish Project")).toHaveCount(0);
    await outcomeAction(page, second, "Mark as met");
    await expect(page.getByText("2 of 2 outcomes met")).toBeVisible();
    await button(page, "Finish Project").click();
    await expect(page.getByRole("heading", { name: "Project finished" })).toBeVisible();
    await expect
      .poll(() => readWrittenProject(fixture, name), { timeout: 15_000 })
      .toMatchObject({
        project: { status: "completed", summary: goal, leadAccountId: fixture.member.accountId },
        outcomes: [
          {
            sentence: first,
            metBy: fixture.member.accountId,
            metAt: expect.any(Number),
            tasks: ["Check receipt downloads"],
            documents: [document],
          },
          {
            sentence: second,
            metBy: fixture.member.accountId,
            metAt: expect.any(Number),
            tasks: ["Verify refund references"],
            documents: [],
          },
        ],
        taskCount: 2,
        evidenceCount: 1,
      });
    await page.reload();
    await expect(page.getByRole("heading", { name: "Project finished" })).toBeVisible();
    await expect(evidence).toBeVisible();
    await page.getByRole("link", { name: "All Projects", exact: true }).click();
    await expect(projectRow(page, name)).toHaveCount(0);
    await button(page, "Show 1 finished").click();
    await expect(projectRow(page, name)).toContainText("2 of 2 outcomes met");
    await expect(projectRow(page, name)).toContainText("Every shop can download a receipt.");
  } finally {
    await fixture.dispose();
  }
});

test("Project Activity keeps the original values and excludes Task changes for Guests", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const fixture = await startProjectAcceptance(browser);
  try {
    const send = (type: string, payload: object) =>
      fixture.client.mutate({ type, payload, mutationId: crypto.randomUUID() });
    const projectId = crypto.randomUUID();
    const outcomeId = crypto.randomUUID();
    const initial = await send("projects.create", {
      id: projectId,
      name: "Payments rewrite",
      summary: "All payments use the new ledger.",
      leadAccountId: fixture.owner.accountId,
      targetDate: "2027-01-09",
      repositories: ["github.com/acme/pay"],
    });
    await send("projects.update", {
      id: projectId,
      name: "Payments v2",
      summary: "All card payments use the new ledger.",
      leadAccountId: fixture.member.accountId,
      targetDate: "2027-01-16",
      repositories: ["github.com/acme/pay", "github.com/acme/ledger"],
    });
    await send("projects.addOutcome", {
      projectId,
      id: outcomeId,
      sentence: "Safari payments work",
    });
    await send("projects.addDecision", {
      projectId,
      id: crypto.randomUUID(),
      text: "Refunds and disputes stay on the old ledger for now",
    });
    await send("projects.updateOutcome", {
      projectId,
      id: outcomeId,
      sentence: "Safari and Apple Pay work as well as Chrome",
    });
    const taskId = crypto.randomUUID();
    await send("tasks.create", { id: taskId, projectId, outcomeId, title: "Check Safari" });
    await send("tasks.update", { id: taskId, statusId: "status_accepted" });
    const project = projectMutationResultSchema.parse(initial.result).project;
    const page = await fixture.openGuest();
    await page.goto(fixture.workspaceUrl(page.url(), projectLinkReference(project)));
    await expect(page.getByRole("heading", { name: "Payments v2" })).toBeVisible();
    await expect(page.getByRole("complementary", { name: "Activity" })).toHaveCount(0);
    const about = page.getByRole("complementary", { name: "About this Project" });
    await expect(about).toBeVisible();
    const position = await about.boundingBox();
    await openProjectActivity(page);
    const activity = page.getByRole("complementary", { name: "Activity" });
    await expect(activity).toBeFocused();
    await expect(about).toHaveCount(0);
    expect(await activity.boundingBox()).toEqual(position);
    const rows = activity.getByRole("listitem");
    await expect(rows).toHaveCount(14);
    await expect(rows.first()).toContainText(
      "Changed the outcome from Safari payments work to Safari and Apple Pay work as well as Chrome",
    );
    await expect(activity).toContainText("Changed the name from Payments rewrite to Payments v2");
    await expect(activity).toContainText(
      "Changed the goal from All payments use the new ledger. to All card payments use the new ledger.",
    );
    await expect(activity).toContainText("Changed the lead from Leen to Mei");
    await expect(activity).toContainText("Moved the target from 2027-01-09 to 2027-01-16");
    await expect(activity).toContainText("Added github.com/acme/ledger");
    await expect(activity).toContainText("Refunds and disputes stay on the old ledger for now");
    await expect(activity).not.toContainText("PAY-1");
    await expect(activity).not.toContainText("Check Safari");
    for (const row of await rows.all()) {
      await expect(row).toContainText("Leen");
      await expect(row.locator("time")).toHaveAttribute(
        "datetime",
        /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/,
      );
    }
    await homeShot(page, "activity");
    await page.keyboard.press("Escape");
    await expect(about).toBeVisible();
    await expect(activity).toHaveCount(0);
  } finally {
    await fixture.dispose();
  }
});

test("A met outcome shows evidence and follows accepted deliveries when a Task moves", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const fixture = await startProjectAcceptance(browser);
  try {
    const send = (type: string, payload: object, mutationId = crypto.randomUUID()) =>
      fixture.client.mutate({ type, payload, mutationId });
    const projectId = crypto.randomUUID();
    const outcomeId = crypto.randomUUID();
    const other = crypto.randomUUID();
    const sentence = "European cards pass 3-D Secure without a second redirect";
    const result = await send("projects.create", {
      id: projectId,
      name: "Payments v2",
      summary:
        "All card payments move to the new ledger, so no payment is booked twice and European cards are paid without leaving the page. The old checkout is switched off on January 16.",
      targetDate: "2027-01-16",
      leadAccountId: fixture.member.accountId,
      repositories: ["github.com/acme/pay", "github.com/acme/ledger"],
    });
    const project = projectMutationResultSchema.parse(result.result).project;
    await send("projects.addOutcome", {
      projectId,
      id: other,
      sentence: "Every card payment settles through the new ledger",
    });
    const safari = crypto.randomUUID();
    await send("projects.addOutcome", {
      projectId,
      id: safari,
      sentence: "Safari and Apple Pay work as well as Chrome",
    });
    await send("projects.addOutcome", { projectId, id: outcomeId, sentence });
    await send("tasks.create", {
      id: crypto.randomUUID(),
      projectId,
      outcomeId: other,
      title: "Refund flow for partial captures",
      assignee: { kind: "member", accountId: fixture.owner.accountId },
    });
    await send("tasks.create", {
      id: crypto.randomUUID(),
      projectId,
      outcomeId: safari,
      title: "Safari checkout fixes",
      assignee: { kind: "member", accountId: fixture.member.accountId },
      statusId: "status_in_progress",
    });
    for (const text of [
      "Write to the ledger only through its client",
      "Refunds and disputes stay on the old ledger for now",
    ]) {
      await send("projects.addDecision", { id: crypto.randomUUID(), projectId, text });
    }
    for (const title of ["Incident log", "Refund policy"]) {
      await send("documents.create", { id: crypto.randomUUID(), projectId, title });
    }
    const documentId = crypto.randomUUID();
    await send("documents.create", { id: documentId, projectId, title: "Checkout runbook" });
    await send("projects.updateOutcome", {
      projectId,
      id: outcomeId,
      note: "Tried with test cards of four banks. All stayed on the page.",
    });
    const page = await fixture.openMember();
    await page.goto(fixture.workspaceUrl(page.url(), projectLinkReference(project)));
    const group = page.getByRole("region", { name: sentence });
    const add = async (kind: string) => {
      await outcomeAction(page, sentence, "Add evidence...");
      const dialog = page.getByRole("dialog", { name: "Add evidence" });
      await dialog.getByLabel("Evidence type").selectOption(kind);
      return dialog;
    };
    const document = await add("document");
    await document.getByLabel("Document", { exact: true }).selectOption(documentId);
    await button(page, "Add evidence").click();
    await expect(group.getByRole("link", { name: "Checkout runbook" })).toBeVisible();
    const url = "https://github.com/acme/pay/pull/412";
    const linked = await add("link");
    await linked.getByLabel("Link", { exact: true }).fill(url);
    await button(page, "Add evidence").click();
    await expect(group.getByRole("link", { name: "acme/pay · PR 412" })).toHaveAttribute(
      "href",
      url,
    );
    const check = await add("check");
    await check.getByLabel("Command").fill("pnpm test 3ds");
    await check.getByLabel("Result summary").fill("12 tests passed");
    await button(page, "Add evidence").click();
    await outcomeAction(page, sentence, "Mark as met");
    await expect(group).toContainText("Met");
    await expect(group).toContainText("12 tests passed");
    await expect(page.getByRole("region", { name: "Decisions" })).toContainText(
      "Write to the ledger only through its client",
    );
    await expect(page.getByRole("link", { name: "Incident log" })).toBeVisible();
    const assignment = page.locator('[data-slot="waiting-mention"]');
    await expect(assignment).toContainText("Safari checkout fixes");
    await assignment.getByRole("button", { name: "Later" }).click();
    await expect(assignment).toHaveCount(0);
    await page.mouse.move(0, 0);
    await expect(page.locator('[data-slot="task-toast"]')).toHaveCount(0, { timeout: 9_000 });
    await homeShot(page, "evidence");
    const guest = await fixture.openGuest();
    await guest.goto(fixture.workspaceUrl(guest.url(), projectLinkReference(project)));
    await expect(guest.getByRole("region", { name: sentence })).toContainText("12 tests passed");
    await expect(guest.getByRole("button", { name: /Remove evidence/ })).toHaveCount(0);
    for (const label of ["Checkout runbook", "acme/pay · PR 412", "pnpm test 3ds"]) {
      const remove = button(page, `Remove evidence: ${label}`);
      await remove.hover({ timeout: 5000 });
      await remove.click({ timeout: 5000 });
    }
    await expect(group.getByRole("list", { name: "Evidence" })).toHaveCount(0);
    await openProjectActivity(guest);
    const activity = guest.getByRole("complementary", { name: "Activity" });
    for (const action of ["Added evidence", "Removed evidence"]) {
      const row = activity
        .getByRole("listitem")
        .filter({ hasText: action })
        .filter({ hasText: "12 tests passed" });
      await expect(row).toContainText("Mei");
      await expect(row).toContainText(sentence);
    }
    await send("documents.delete", { id: documentId });
    await expect(guest.getByText("Checkout runbook", { exact: true })).toHaveCount(0);
    const removed = activity
      .getByRole("listitem")
      .filter({ hasText: "Removed evidence" })
      .filter({ hasText: "Checkout runbook" });
    await expect(removed).toContainText(sentence);
    const parentTaskId = crypto.randomUUID();
    const taskId = crypto.randomUUID();
    await send("tasks.create", { id: parentTaskId, title: "Verify cards", projectId, outcomeId });
    await send("tasks.create", { id: taskId, parentTaskId, title: "Verify 3-D Secure" });
    const computer = createEnvironment();
    expect((await link(fixture.service, fixture.owner, computer, "MacBook Pro")).status).toBe(200);
    const workId = crypto.randomUUID();
    await send(
      "tasks.startWork",
      { taskId, environmentId: computer.id, agentName: "Codex", startedAt: Date.now() },
      workId,
    );
    await send("tasks.deliver", {
      taskId,
      workId,
      environmentId: computer.id,
      summary: "All cards passed",
      findings: [],
      checks: [],
      pullRequest: null,
      files: [],
      source: { kind: "no_repository" },
    });
    await expect(group.getByRole("list", { name: "Evidence" })).toHaveCount(0);
    await send("tasks.decideDelivery", { taskId, revision: 1, decision: "accepted" });
    const delivery = page.getByRole("button", { name: /Verify 3-D Secure.*r1/ });
    await expect(group.getByRole("list", { name: "Evidence" })).toContainText("Verify 3-D Secure");
    await expect(delivery).toBeVisible();
    await send("tasks.update", { id: parentTaskId, outcomeId: other });
    await expect(group.getByRole("list", { name: "Evidence" })).toHaveCount(0);
    await expect(
      page.getByRole("region", { name: "Every card payment settles through the new ledger" }),
    ).toContainText("Verify 3-D Secure");
  } finally {
    await fixture.dispose();
  }
});

test("Members write outcomes and Tasks where they stand and Guests see the same record", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const fixture = await startProjectAcceptance(browser);
  try {
    const sentence = "A shop takes a card payment by holding the card to the iPhone";
    const goal = "Shops can take card payments on an iPhone, without a reader.";
    const result = await fixture.client.mutate({
      mutationId: crypto.randomUUID(),
      type: "projects.create",
      payload: {
        id: crypto.randomUUID(),
        name: "Tap to Pay",
        icon: "flag",
        color: "tile-3",
        summary: goal,
        repositories: ["github.com/acme/pay"],
        leadAccountId: fixture.member.accountId,
      },
    });
    const project = projectMutationResultSchema.parse(result.result).project;
    const page = await fixture.openMember();
    await page.goto(fixture.workspaceUrl(page.url(), projectLinkReference(project)));
    await expect(page.getByRole("heading", { name: project.name })).toBeVisible();
    await expect(page.getByText("No outcomes yet", { exact: true })).toBeVisible();
    await button(page, "Add outcome").click();
    await enter(page, "Outcome", sentence);
    await expect(page.getByText("0 of 1 outcomes met")).toBeVisible();
    await expect(page.getByText("Not sorted yet")).toHaveCount(0);
    await button(page, "Add Task").click();
    await enter(page, "Task title", "Read a card on the iPhone");
    await expect(button(page, "Read a card on the iPhone")).toBeVisible();
    await expect(page.getByText("Not sorted yet")).toHaveCount(0);
    await button(page, "Add Task").click();
    await enter(page, "Task title", "Send the payment to the new ledger");
    await button(page, "Add outcome").click();
    await page
      .getByRole("textbox", { name: "Outcome", exact: true })
      .fill("A declined card says why, and can be tried again");
    await homeShot(page, "byHand");
    await smallHomeShot(page, "byHand");
    await page.keyboard.press("Escape");
    const first = button(page, sentence);
    await expect(button(page, "Add outcome")).toBeFocused();
    await first.focus();
    await page.keyboard.press("ArrowLeft");
    await expect(button(page, "Read a card on the iPhone")).toHaveCount(0);
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowDown");
    const read = button(page, "Read a card on the iPhone");
    await expect(read).toBeFocused();
    const url = page.url();
    await page.keyboard.press("Enter");
    const card = page.getByRole("complementary", { name: "Task", exact: true });
    await expect(card).toBeFocused();
    await expect(card).toContainText("Read a card on the iPhone");
    await expect(first).toBeVisible();
    expect(page.url()).toBe(url);
    await page.keyboard.press("Escape");
    await expect(read).toBeFocused();
    await expect(card).toHaveCount(0);

    const second = "A declined card says why, and can be tried again";
    await button(page, "Add outcome").click();
    await enter(page, "Outcome", second);
    await outcomeAction(page, second, "Move up");
    await expect(
      page.getByRole("group", { name: "Outcomes and Tasks" }).getByRole("heading").first(),
    ).toHaveText(second);
    await outcomeAction(page, second, "Edit");
    const renamed = "A declined card can be tried again";
    await enter(page, "Outcome", renamed);
    await moveTask(page, "Read a card on the iPhone", renamed);
    await expect(page.getByRole("region", { name: renamed })).toContainText(
      "Read a card on the iPhone",
    );
    await moveTask(page, "Read a card on the iPhone", "Not sorted yet");
    await expect(page.getByRole("region", { name: "Not sorted yet" })).toContainText(
      "Read a card on the iPhone",
    );
    await homeShot(page, "unsorted");
    await smallHomeShot(page, "unsorted");
    await button(page, "Task actions: Read a card on the iPhone").click();
    await homeShot(page, "taskMenu");
    await page.keyboard.press("Escape");

    await outcomeAction(page, renamed, "Mark as met");
    await expect(page.getByText("1 of 2 outcomes met")).toBeVisible();
    await expect(page.getByRole("region", { name: renamed })).toContainText("Met");
    await button(page, `Outcome actions: ${renamed}`).click();
    await homeShot(page, "outcomeMenu");
    await page.getByRole("menuitem", { name: "Not met yet" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.getByText("0 of 2 outcomes met")).toBeVisible();
    await expect(button(page, "Undo")).toBeVisible();
    await expect(page.getByRole("textbox", { name: "What is missing?" })).toBeFocused();
    await homeShot(page, "reopened");
    await button(page, "Undo").click();
    await expect(page.getByText("1 of 2 outcomes met")).toBeVisible();
    await expect(button(page, `${renamed} Met`)).toBeFocused();
    await outcomeAction(page, renamed, "Not met yet");
    await expect(page.getByRole("textbox", { name: "What is missing?" })).toBeFocused();
    await enter(page, "What is missing?", "The failure message still needs a reason.");
    const guest = await fixture.openGuest();
    await guest.goto(url);
    await expect(guest.getByText("The failure message still needs a reason.")).toBeVisible();
    await expect(guest.getByText("0 of 2 outcomes met")).toBeVisible();
    await expect(
      guest
        .locator('[data-slot="project-detail"]')
        .getByRole("button", { name: /Add|Edit|New Bot|Task actions|Outcome actions/ }),
    ).toHaveCount(0);
    await openProjectActivity(guest);
    const activity = guest.getByRole("complementary", { name: "Activity" });
    await expect(
      activity.getByRole("listitem").filter({ hasText: "Reopened" }).first(),
    ).toContainText("Mei");
    await expect(activity).toContainText(`Changed the outcome from ${second} to ${renamed}`);
    await guest.keyboard.press("Escape");
    await expect(guest.getByRole("complementary", { name: "About this Project" })).toBeVisible();
    await outcomeAction(page, renamed, "Remove");
    await expect(page.getByText("0 of 1 outcomes met")).toBeVisible();
    await expect(page.getByRole("region", { name: renamed })).toHaveCount(0);

    const longName = "商户当天收到货款，旧的结算页面在一月十六日关闭".repeat(4);
    const longOutcome = "每笔支付只入账一次，退款时也能查到原始交易记录".repeat(5);
    await button(page, `Edit Project name: ${project.name}`).click();
    await enter(page, "Project name", longName);
    await outcomeAction(page, sentence, "Edit");
    await enter(page, "Outcome", longOutcome);
    await page.setViewportSize({ width: 720, height: 900 });
    for (const text of [longName, longOutcome]) {
      const row = page.getByRole("heading", { name: text });
      await expect(row).toBeVisible();
      expect(
        await row.evaluate(
          (node) => node.scrollWidth <= node.clientWidth && node.clientHeight > 40,
        ),
      ).toBe(true);
    }
    if ((await button(page, "About").getAttribute("aria-expanded")) === "true")
      await button(page, "Close About").click();
    await button(page, "About").click();
    await expect(page.getByRole("complementary", { name: "About this Project" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(button(page, "About")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("heading", { name: "Projects", exact: true })).toBeVisible();
  } finally {
    await fixture.dispose();
  }
});

test("Members write and take back decisions in About and Guests read the finished Project", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const fixture = await startProjectAcceptance(browser);
  try {
    const projectId = crypto.randomUUID();
    const result = await fixture.client.mutate({
      mutationId: crypto.randomUUID(),
      type: "projects.create",
      payload: {
        id: projectId,
        name: "Instant payouts",
        summary: "Merchants get their money the same day.",
        leadAccountId: fixture.member.accountId,
      },
    });
    const project = projectMutationResultSchema.parse(result.result).project;
    const remaining = "Payouts in euros first";
    await fixture.client.mutate({
      mutationId: crypto.randomUUID(),
      type: "projects.addDecision",
      payload: { id: crypto.randomUUID(), projectId, text: remaining },
    });
    const page = await fixture.openMember();
    const url = fixture.workspaceUrl(page.url(), projectLinkReference(project));
    await page.goto(url);
    const decisions = page.getByRole("region", { name: "Decisions" });
    const add = button(page, "Add a decision");
    const field = page.getByRole("textbox", { name: "What was decided?" });
    await expect(decisions).toContainText("Leen");
    await expect(button(page, `Decision actions: ${remaining}`)).toBeVisible();
    await add.click();
    await expect(field).toBeFocused();
    await field.fill("One payout a day, at 18:00");
    await homeShot(page, "decisionNew");
    await field.press("Escape");
    await expect(add).toBeFocused();
    await expect(field).toHaveCount(0);
    await expect(decisions).not.toContainText("One payout a day");
    await add.click();
    const original = "Write to the ledger only through its client";
    await field.fill(original);
    await field.press("Enter");
    await expect(decisions).toContainText(original);
    await expect(decisions).toContainText("Mei");
    await expect(decisions.locator("time").first()).toHaveAttribute(
      "datetime",
      /^\d{4}-\d{2}-\d{2}/,
    );
    const actions = button(page, `Decision actions: ${original}`);
    await expect(actions).toBeEnabled();
    await actions.press("Enter");
    await homeShot(page, "decisionMenu");
    await page.getByRole("menuitem", { name: "Edit" }).click();
    await expect(field).toHaveValue(original);
    const changed = "退款以银行到账时间为准";
    await field.fill(changed);
    await field.press("Enter");
    await button(page, `Decision actions: ${changed}`).click();
    await page.getByRole("menuitem", { name: "Take back" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(decisions).not.toContainText(changed);
    await expect(button(page, "Undo")).toBeVisible();
    await homeShot(page, "decisionTaken");
    await button(page, "Undo").click();
    await expect(decisions).toContainText(changed);
    await button(page, `Decision actions: ${changed}`).click();
    await page.getByRole("menuitem", { name: "Take back" }).click();
    await openProjectActivity(page);
    await expect(
      page
        .getByRole("complementary", { name: "Activity" })
        .getByRole("listitem")
        .filter({
          hasText: `Took back the decision ${changed}`,
        })
        .first(),
    ).toContainText("Mei");
    await page.keyboard.press("Escape");
    const latest = "Daily payouts at 18:00";
    await add.click();
    await field.fill(latest);
    await field.press("Enter");
    await expect(decisions).toContainText(latest);
    await expect
      .poll(async () => {
        const current = await fixture.client.pull({ sinceSeq: 0 });
        return JSON.stringify(current);
      })
      .toContain(latest);
    await fixture.client.mutate({
      mutationId: crypto.randomUUID(),
      type: "projects.update",
      payload: { id: projectId, status: "completed" },
    });
    const guest = await fixture.openGuest();
    await guest.goto(url);
    const guestDecisions = guest.getByRole("region", { name: "Decisions" });
    await expect(guestDecisions).toContainText(remaining);
    await expect(guestDecisions).toContainText(latest);
    await expect(guestDecisions).not.toContainText(changed);
    await expect(guestDecisions.getByRole("button")).toHaveCount(0);
    await openProjectActivity(guest);
    await expect(guest.getByRole("complementary", { name: "Activity" })).toContainText(changed);
  } finally {
    await fixture.dispose();
  }
});

test("A decision draft survives withdrawal, restoration and a rejected offline edit", async ({
  browser,
}, testInfo) => {
  test.setTimeout(120_000);
  const fixture = await startProjectAcceptance(browser);
  try {
    const projectId = crypto.randomUUID();
    const identity = { projectId, id: crypto.randomUUID() };
    const original = "One payout a day";
    const draft = "Two payouts a day";
    const mutate = (type: string, payload: object) =>
      fixture.client.mutate({ mutationId: crypto.randomUUID(), type, payload });
    const result = await mutate("projects.create", {
      id: projectId,
      name: "Payouts",
      leadAccountId: fixture.member.accountId,
    });
    const project = projectMutationResultSchema.parse(result.result).project;
    await mutate("projects.addDecision", { ...identity, text: original });
    const page = await fixture.openMember();
    await page.goto(fixture.workspaceUrl(page.url(), projectLinkReference(project)));
    const decisions = page.getByRole("region", { name: "Decisions" });
    const field = page.getByRole("textbox", { name: "What was decided?" });
    await button(page, "Decision actions: " + original).click();
    await page.getByRole("menuitem", { name: "Edit" }).click();
    await field.fill(draft);
    await mutate("projects.takeBackDecision", identity);
    await expect(button(page, "Add as new decision")).toBeFocused();
    await expect(decisions).toContainText(draft);
    await page.screenshot({ path: testInfo.outputPath("withdrawal.png") });
    await mutate("projects.restoreDecision", identity);
    await expect(field).toHaveValue(draft);
    await expect(field).toBeFocused();
    await page.context().setOffline(true);
    await field.press("Enter");
    await expect(field).toHaveCount(0);
    await expect(decisions).toContainText(draft);
    await mutate("projects.update", { id: projectId, leadAccountId: fixture.owner.accountId });
    await page.context().setOffline(false);
    await expect(decisions).toContainText(
      "Ask the author or Project lead to change this decision.",
      { timeout: 30_000 },
    );
    await expect(decisions).toContainText(original);
    await expect(decisions).toContainText(draft);
    await page.screenshot({ path: testInfo.outputPath("refused.png") });
    await page.reload();
    await expect(decisions).toContainText(draft);
    await button(page, "Add as new decision").click();
    await expect(field).toHaveValue(draft);
    await field.press("Enter");
    await expect(button(page, "Decision actions: " + draft)).toBeVisible();
    await expect(decisions).not.toContainText("Decision not saved");
  } finally {
    await fixture.dispose();
  }
});
