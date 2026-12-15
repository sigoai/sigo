import { expect, test, type Browser, type Locator } from "@playwright/test";

import {
  CREATE_TASK_MUTATION,
  DELETE_TASK_MUTATION,
  GET_TASK_CONTEXT_QUERY,
  LIST_TASK_EVENTS_QUERY,
  RESOLVE_TASK_BY_NUMBER_QUERY,
  resolveTaskByNumberResultSchema,
  listTaskEventsResultSchema,
} from "../../contexts/tasks/src/contract.ts";
import { CREATE_PROJECT_MUTATION } from "../../contexts/workspaces/src/contract.ts";
import { startProjectAcceptance, type ProjectPlatform } from "./project-acceptance-fixture.ts";
import { captureProjectDesign } from "./project-design-shots.ts";

function paste(field: Locator, text: string) {
  return field.evaluate((input, source) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", source);
    return input.dispatchEvent(
      new ClipboardEvent("paste", {
        clipboardData,
        bubbles: true,
        cancelable: true,
      }),
    );
  }, text);
}

async function verifyPaste(browser: Browser, platform: ProjectPlatform) {
  const fixture = await startProjectAcceptance(browser, platform);
  try {
    const { client } = fixture;
    const root = crypto.randomUUID();
    const mutate = (type: string, payload: unknown) =>
      client.mutate({ mutationId: crypto.randomUUID(), type, payload });
    await mutate(CREATE_TASK_MUTATION, {
      id: root,
      title: "Move invoices to the new PDF renderer",
    });
    const page = await fixture.openMember();
    await page.getByRole("tab", { name: "Tasks", exact: true }).click();
    const url = new URL(page.url());
    url.searchParams.set("task", "PAY-1");
    await page.goto(url.href);

    const composer = page.getByRole("group", { name: "Sub-task composer" });
    const field = composer.getByRole("textbox", { name: "Sub-task title" });
    const submit = composer.getByRole("button", { name: /^Create .*sub-task/ });
    const add = page.getByRole("button", { name: "Add sub-tasks", exact: true });
    const toast = page.locator('[data-slot="task-toast"]');
    const undo = toast.getByRole("button", { name: /^Undo/ });
    const readTask = (taskId: string) =>
      client
        .query({ type: GET_TASK_CONTEXT_QUERY, payload: { taskId } })
        .then(({ result }) => result);
    const readBatches = () =>
      client.query({ type: LIST_TASK_EVENTS_QUERY, payload: { taskId: root } }).then(({ result }) =>
        listTaskEventsResultSchema
          .parse(result)
          .events.filter((event) => event.kind === "sub_tasks_added")
          .map((event) =>
            event.payload && "subTasks" in event.payload ? event.payload.subTasks : [],
          ),
      );

    await add.click();
    expect(await paste(field, "- Pick the renderer")).toBe(true);
    await expect(composer.getByRole("checkbox")).toHaveCount(0);
    const overLimit = Array.from({ length: 63 }, (_, index) => `- Task ${index + 1}`).join("\n");
    expect(await paste(field, overLimit)).toBe(false);
    await expect(composer.getByRole("alert")).toContainText("Remove 13 lines to continue");
    const raw = composer.getByRole("textbox", { name: "Pasted lines" });
    await expect(raw).toHaveValue(overLimit);
    await expect(submit).toBeDisabled();
    await expect.poll(readBatches).toEqual([]);
    await captureProjectDesign(page, platform, "DeskTaskDetail", { state: "paste-limit" }, [
      "wide",
      "narrow",
    ]);
    await raw.fill(
      "- [x] Pick the renderer\n1. Port the invoice template\n  - Line items and taxes\n  - Refund notes\n- Match the old page breaks\n- Regenerate the November invoices\n  - Spot-check 20 invoices\n- Keep the old invoice numbers\n- Remove the old renderer",
    );
    const checkedOff = composer.getByRole("checkbox", { name: "Create Pick the renderer" });
    await expect(checkedOff).not.toBeChecked();
    await expect(submit).toHaveText(/Create 8 sub-tasks/);
    await captureProjectDesign(page, platform, "DeskTaskDetail", { state: "paste-preview" }, [
      "wide",
      "narrow",
    ]);
    await composer.getByRole("checkbox", { name: "Create Port the invoice template" }).uncheck();
    await composer.getByRole("checkbox", { name: "Create Match the old page breaks" }).uncheck();
    await expect(submit).toHaveText(/Create 6 sub-tasks/);
    await page.keyboard.press("Enter");
    await expect(composer).toHaveCount(0);
    await expect(toast).toContainText("6 sub-tasks created");
    const activity = page.getByRole("region", { name: "Activity", exact: true });
    await expect(activity.getByText("added 6 sub-tasks")).toHaveCount(1);
    await activity.getByText("added 6 sub-tasks").click();
    await expect(activity.getByText("Line items and taxes")).toBeVisible();
    await captureProjectDesign(
      page,
      platform,
      "DeskTaskDetail",
      { state: "paste-created" },
      ["wide", "narrow"],
      { includeTaskToast: true },
    );
    const [created] = await readBatches();
    expect(created?.map(({ title, depth }) => [title, depth])).toEqual([
      ["Line items and taxes", 0],
      ["Refund notes", 0],
      ["Regenerate the November invoices", 0],
      ["Spot-check 20 invoices", 1],
      ["Keep the old invoice numbers", 0],
      ["Remove the old renderer", 0],
    ]);
    const lineItems = created?.[0];
    expect(lineItems).toBeDefined();
    await expect
      .poll(() => readTask(lineItems!.id))
      .toMatchObject({ task: { parentTaskId: root } });
    await undo.click();
    await expect
      .poll(() => Promise.all((created ?? []).map(({ id }) => readTask(id))))
      .toEqual(Array(6).fill(null));
    await expect.poll(() => readTask(root)).toMatchObject({ task: { id: root } });

    await add.click();
    await paste(field, "First new Task\nSecond new Task");
    await submit.click();
    await expect(toast).toContainText("2 sub-tasks created");
    await expect.poll(async () => (await readBatches()).length).toBe(2);
    const [, nextBatch] = await readBatches();
    const first = nextBatch?.[0];
    expect(first).toBeDefined();
    await mutate(CREATE_TASK_MUTATION, {
      id: crypto.randomUUID(),
      title: "Work from another member",
      parentTaskId: first!.id,
    });
    await undo.click();
    await expect(toast).toContainText(`Someone added a sub-task to ${first!.identifier}`);
    await expect
      .poll(() => readTask(first!.id))
      .toMatchObject({ task: { title: "First new Task" } });
    await expect(page.getByRole("button", { name: "Second new Task", exact: true })).toBeVisible();
  } finally {
    await fixture.dispose();
  }
}

test("previews, creates, and safely undoes pasted sub-tasks", async ({ browser }) => {
  test.setTimeout(150_000);
  await verifyPaste(browser, "web");
});

test("previews, creates, and safely undoes pasted sub-tasks in Electron @desktop", async ({
  browser,
}) => {
  test.skip(process.env.SIGO_TEST_DESKTOP !== "1", "Requires an Electron graphical session.");
  test.setTimeout(150_000);
  await verifyPaste(browser, "desktop");
});

test("replays an offline pasted tree when another member deletes its external parent", async ({
  browser,
}) => {
  test.setTimeout(150_000);
  const fixture = await startProjectAcceptance(browser, "web");
  try {
    const { client } = fixture;
    const projectId = crypto.randomUUID();
    const parentId = crypto.randomUUID();
    const mutate = (type: string, payload: unknown) =>
      client.mutate({ mutationId: crypto.randomUUID(), type, payload });
    await mutate(CREATE_PROJECT_MUTATION, { id: projectId, name: "Payments v2" });
    await mutate(CREATE_TASK_MUTATION, { id: parentId, title: "Old parent", projectId });
    const page = await fixture.openMember();
    await page.getByRole("tab", { name: "Tasks", exact: true }).click();
    const url = new URL(page.url());
    url.searchParams.set("task", "PAY-1");
    await page.goto(url.href);

    const add = page.getByRole("button", { name: "Add sub-tasks", exact: true });
    await expect(add).toBeVisible();
    await page.context().setOffline(true);
    try {
      await add.click();
      await paste(
        page.getByRole("textbox", { name: "Sub-task title" }),
        "- Batch A\n  - Batch B\n    - Batch C\n    - Batch D",
      );
      await page.getByRole("button", { name: "Create 4 sub-tasks", exact: true }).click();
      const children = page.getByRole("region", { name: "Sub-tasks", exact: true });
      for (const title of ["Batch A", "Batch B", "Batch C", "Batch D"]) {
        await expect(children.getByRole("button", { name: title, exact: true })).toBeVisible();
      }
      await mutate(DELETE_TASK_MUTATION, { id: parentId, subtree: true });
    } finally {
      await page.context().setOffline(false);
    }

    await expect(page.getByRole("heading", { name: "Batch A", exact: true })).toBeVisible();
    await expect(
      page.getByRole("status").filter({ hasText: "is a top-level Task in Payments v2" }),
    ).toBeVisible();
    const read = (number: number) =>
      client
        .query({
          type: RESOLVE_TASK_BY_NUMBER_QUERY,
          payload: { number },
        })
        .then(({ result }) => resolveTaskByNumberResultSchema.parse(result));
    const activity = page.getByRole("region", { name: "Activity", exact: true });
    await expect(activity.getByText("added 3 sub-tasks")).toHaveCount(1);
    await expect(activity.getByText("Parent removed")).toBeVisible();
    const [a, b, c, d, extra] = await Promise.all([2, 3, 4, 5, 6].map(read));
    expect(a).toMatchObject({
      resolved: { task: { title: "Batch A", parentTaskId: null, projectId } },
    });
    const parent = a?.found ? a.resolved.task?.id : undefined;
    expect(b).toMatchObject({
      resolved: { task: { title: "Batch B", parentTaskId: parent, projectId } },
    });
    const nested = b?.found ? b.resolved.task?.id : undefined;
    expect(c).toMatchObject({
      resolved: { task: { title: "Batch C", parentTaskId: nested, projectId } },
    });
    expect(d).toMatchObject({
      resolved: { task: { title: "Batch D", parentTaskId: nested, projectId } },
    });
    expect(c?.found && c.resolved.task?.sortKey).toBeTruthy();
    expect(d?.found && d.resolved.task?.sortKey).toBeTruthy();
    expect(
      String(c?.found && c.resolved.task?.sortKey) < String(d?.found && d.resolved.task?.sortKey),
    ).toBe(true);
    expect(extra).toEqual({ found: false });
  } finally {
    await fixture.dispose();
  }
});
