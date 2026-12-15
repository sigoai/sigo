import { expect, test, type Browser, type Locator, type Page } from "@playwright/test";

import {
  CREATE_TASK_MUTATION,
  GET_TASK_CONTEXT_QUERY,
  LIST_TASK_EVENTS_QUERY,
  listTaskEventsResultSchema,
} from "../../contexts/tasks/src/contract.ts";
import {
  collabDescriptionConversionPath,
  collabRoomSyncPath,
  formatTaskDescriptionRoomId,
  markdownToYjsState,
} from "../../packages/collab/src/schema.ts";
import {
  projectMod,
  startProjectAcceptance,
  type ProjectAcceptance,
  type ProjectPlatform,
} from "./project-acceptance-fixture.ts";
import { captureProjectDesign } from "./project-design-shots.ts";

function description(page: Page) {
  return page.locator('[data-slot="task-description-editor"]');
}

function convert(page: Page) {
  return page.getByRole("button", { name: /Convert to sub-tasks/ });
}

function taskMentions(page: Page) {
  return description(page).locator('[data-mention-kind="task"]');
}

function undo(page: Page) {
  return page.getByRole("button", { name: /^Undo/ }).first();
}

async function openTask(page: Page, number = 1) {
  await page.getByRole("tab", { name: "Tasks", exact: true }).click();
  const url = new URL(page.url());
  url.searchParams.set("task", `PAY-${number}`);
  await page.goto(url.href);
  await expect(description(page)).toBeVisible();
}

async function selectText(first: Locator, last?: Locator) {
  await expect(first.locator('xpath=ancestor::*[@contenteditable="true"]')).toHaveCount(1);
  const lastHandle = last ? await last.elementHandle() : null;
  try {
    await first.evaluate((start, end) => {
      const firstText = document.createTreeWalker(start, NodeFilter.SHOW_TEXT).nextNode();
      const lastText = document.createTreeWalker(end ?? start, NodeFilter.SHOW_TEXT).nextNode();
      const editor = start.closest<HTMLElement>('[contenteditable="true"]');
      if (!editor || !firstText || !lastText) throw new Error("Cannot select editor text.");
      editor.focus();
      const selection = window.getSelection();
      selection?.setBaseAndExtent(firstText, 0, lastText, lastText.textContent?.length ?? 0);
    }, lastHandle);
  } finally {
    await lastHandle?.dispose();
  }
}

async function seed(fixture: ProjectAcceptance) {
  const root = crypto.randomUUID();
  await fixture.client.mutate({
    mutationId: crypto.randomUUID(),
    type: CREATE_TASK_MUTATION,
    payload: {
      id: root,
      title: "Fix Safari checkout",
      priority: "high",
      descriptionSource: "markdown",
      descriptionMarkdown:
        "Keep the receipt.\n\n- [ ] Preserve the terms checkbox\n- [x] **Show the card form**\n  - [ ] Keep the cart\n- [ ] Keep acceptance separate\n\nTail text",
    },
  });
  return root;
}

function readCreated(fixture: ProjectAcceptance, taskId: string) {
  return fixture.client
    .query({ type: LIST_TASK_EVENTS_QUERY, payload: { taskId } })
    .then(({ result }) =>
      listTaskEventsResultSchema
        .parse(result)
        .events.flatMap((event) =>
          event.kind === "sub_tasks_added" && event.payload && "subTasks" in event.payload
            ? [event.payload.subTasks]
            : [],
        ),
    );
}

async function verifyConversion(browser: Browser, platform: ProjectPlatform) {
  const fixture = await startProjectAcceptance(browser, platform);
  try {
    const root = await seed(fixture);
    const page = await fixture.openMember();
    await openTask(page);
    const peer = await fixture.openOwner();
    await openTask(peer);
    const first = description(page).getByText("Show the card form", { exact: true });
    const last = description(page).getByText("Keep the cart", { exact: true });
    await expect(first).toBeVisible();
    await expect(description(page).locator('li[data-type="taskItem"]')).toHaveCount(4);
    await page.keyboard.press(`${projectMod}+Shift+O`);
    await expect(page.getByRole("group", { name: "Sub-task composer" })).toBeVisible();
    await page.keyboard.press("Escape");

    await selectText(first, last);
    await expect(convert(page)).toBeVisible();
    await captureProjectDesign(page, platform, "DeskTaskDetail", { state: "convert" }, [
      "wide",
      "narrow",
    ]);
    await page.keyboard.press(`${projectMod}+Shift+O`);
    await expect(taskMentions(page)).toHaveCount(2);
    await expect(taskMentions(peer)).toHaveCount(2);
    await expect(description(page).locator('li[data-type="taskItem"]')).toHaveCount(2);
    await expect(
      description(page).getByText("Keep acceptance separate", { exact: true }),
    ).toBeVisible();
    const [batch] = await readCreated(fixture, root);
    expect(batch?.map(({ title, depth }) => [title, depth])).toEqual([
      ["Show the card form", 0],
      ["Keep the cart", 1],
    ]);
    await captureProjectDesign(
      page,
      platform,
      "DeskTaskDetail",
      { state: "converted" },
      ["wide", "narrow"],
      { includeTaskToast: true },
    );

    const tail = description(peer).locator("p").filter({ hasText: "Tail text" });
    await expect(tail).toBeVisible();
    await tail.click();
    await peer.keyboard.press("End");
    await peer.keyboard.insertText(" changed by another member");
    await expect(description(page)).toContainText("changed by another member");
    await undo(page).click();
    await expect(taskMentions(page)).toHaveCount(0);
    await expect(taskMentions(peer)).toHaveCount(0);
    await expect(description(page).locator('li[data-type="taskItem"]')).toHaveCount(4);
    await expect(description(page).getByText("Show the card form", { exact: true })).toHaveCSS(
      "font-weight",
      "700",
    );
    await expect(description(page)).toContainText("changed by another member");
    await expect
      .poll(() =>
        Promise.all(
          (batch ?? []).map(({ id }) =>
            fixture.client
              .query({ type: GET_TASK_CONTEXT_QUERY, payload: { taskId: id } })
              .then(({ result }) => result),
          ),
        ),
      )
      .toEqual([null, null]);

    await fixture.demoteMember();
    await expect(description(page)).toHaveAttribute("contenteditable", "false");
    await expect(convert(page)).toHaveCount(0);
  } finally {
    await fixture.dispose();
  }
}

test("Converts selected description items and undoes them alongside co-editing", async ({
  browser,
}) => {
  test.setTimeout(150_000);
  await verifyConversion(browser, "web");
});

test("Converts selected description items and undoes them in Electron @desktop", async ({
  browser,
}) => {
  test.skip(process.env.SIGO_TEST_DESKTOP !== "1", "Requires an Electron graphical session.");
  test.setTimeout(150_000);
  await verifyConversion(browser, "desktop");
});

test("Deduplicates concurrent conversion across members and resumes a lost acknowledgement after reload", async ({
  browser,
}) => {
  test.setTimeout(150_000);
  const fixture = await startProjectAcceptance(browser, "web");
  try {
    const root = await seed(fixture);
    const [owner, member] = await Promise.all([fixture.openOwner(), fixture.openMember()]);
    await Promise.all([openTask(owner), openTask(member)]);
    const endpoint = "**/description-conversion";
    let releaseOwner: () => void = () => undefined;
    let releaseMember: () => void = () => undefined;
    const ownerReleased = new Promise<void>((resolve) => {
      releaseOwner = resolve;
    });
    const memberReleased = new Promise<void>((resolve) => {
      releaseMember = resolve;
    });
    let ownerReady = false;
    let memberReady = false;
    await owner.route(endpoint, async (route) => {
      if (!ownerReady) {
        ownerReady = true;
        await ownerReleased;
        await route.fetch();
      }
      await route.abort();
    });
    await member.route(endpoint, async (route) => {
      memberReady = true;
      await memberReleased;
      await route.continue();
    });
    try {
      for (const page of [owner, member]) {
        await expect
          .poll(async () => {
            await selectText(description(page).getByText("Show the card form", { exact: true }));
            return convert(page).isVisible();
          })
          .toBe(true);
        await convert(page).click();
      }
      await expect.poll(() => ownerReady && memberReady).toBe(true);
      await expect.poll(() => readCreated(fixture, root)).toHaveLength(1);
      releaseOwner();
      await expect(taskMentions(owner)).toHaveCount(1);
      releaseMember();
      await expect(taskMentions(member)).toHaveCount(1);
    } finally {
      releaseOwner();
      releaseMember();
    }
    await owner.unroute(endpoint);
    await owner.reload();
    await expect(taskMentions(owner)).toHaveCount(1);
    await expect.poll(() => readCreated(fixture, root)).toHaveLength(1);
    const winner = await fixture.client
      .query({ type: LIST_TASK_EVENTS_QUERY, payload: { taskId: root } })
      .then(({ result }) =>
        listTaskEventsResultSchema
          .parse(result)
          .events.find((event) => event.kind === "sub_tasks_added"),
      );
    const actionOwner = winner?.actorAccountId === fixture.owner.accountId ? owner : member;
    await expect(undo(actionOwner)).toBeVisible();
    let undoDelivered = false;
    await actionOwner.route(endpoint, async (route) => {
      if (!undoDelivered) {
        undoDelivered = true;
        await route.fetch();
      }
      await route.abort();
    });
    await undo(actionOwner).click();
    await expect.poll(() => undoDelivered).toBe(true);
    await expect(taskMentions(actionOwner)).toHaveCount(0);
    await actionOwner.unroute(endpoint);
    await actionOwner.reload();
    await expect(
      description(actionOwner).getByText("Show the card form", { exact: true }),
    ).toBeVisible();
    await expect(taskMentions(actionOwner)).toHaveCount(0);
    await expect.poll(() => readCreated(fixture, root)).toHaveLength(1);
  } finally {
    await fixture.dispose();
  }
});

test("Keeps edited source text after offline conversion and offers the created Tasks inline", async ({
  browser,
}) => {
  test.setTimeout(150_000);
  const fixture = await startProjectAcceptance(browser, "web");
  try {
    const root = await seed(fixture);
    const [owner, member] = await Promise.all([fixture.openOwner(), fixture.openMember()]);
    await Promise.all([openTask(owner), openTask(member)]);
    const selected = description(member).getByText("Show the card form", { exact: true });
    await expect(selected).toBeVisible();
    await member.context().setOffline(true);
    try {
      await selectText(selected);
      await convert(member).click();
      await expect(
        member
          .getByRole("region", { name: "Sub-tasks", exact: true })
          .getByRole("button", { name: "Show the card form", exact: true }),
      ).toBeVisible();
      await expect(taskMentions(member)).toHaveCount(0);
      await expect.poll(() => readCreated(fixture, root)).toHaveLength(0);
      const original = description(owner).getByText("Show the card form", { exact: true });
      await selectText(original);
      await owner.keyboard.insertText("Show the updated card form");
      await expect(
        description(owner).getByText("Show the updated card form", { exact: true }),
      ).toBeVisible();
    } finally {
      await member.context().setOffline(false);
    }
    const notice = member.locator('[data-slot="description-conversion-notice"]');
    await expect(notice).toContainText("The selected text changed before it could be replaced.");
    await expect(description(member)).toContainText("Show the updated card form");
    await expect(taskMentions(member)).toHaveCount(0);
    await captureProjectDesign(member, "web", "DeskTaskDetail", { state: "convert-conflict" }, [
      "wide",
      "narrow",
    ]);
    await member.reload();
    await notice.getByRole("button", { name: "Show sub-tasks", exact: true }).click();
    await expect(member.locator('[data-conversion-highlight="true"]')).toContainText(
      "Show the card form",
    );
    await notice.getByRole("button", { name: "Undo", exact: true }).click();
    await expect(notice).toHaveCount(0);
    await expect(description(member)).toContainText("Show the updated card form");
  } finally {
    await fixture.dispose();
  }
});

test("Reconciles an offline conversion and blocks Undo for a child edit before its snapshot settles", async ({
  browser,
}) => {
  test.setTimeout(150_000);
  const fixture = await startProjectAcceptance(browser, "web");
  try {
    const root = await seed(fixture);
    const member = await fixture.openMember();
    await openTask(member);
    const selected = description(member).getByText("Show the card form", { exact: true });
    await expect(selected).toBeVisible();
    await member.context().setOffline(true);
    try {
      await selectText(selected);
      await convert(member).click();
      await expect(member.locator('[data-slot="description-conversion-notice"]')).toContainText(
        "Creating sub-tasks",
      );
      await expect(taskMentions(member)).toHaveCount(0);
    } finally {
      await member.context().setOffline(false);
    }
    await expect(taskMentions(member)).toHaveCount(1);
    const { result } = await fixture.client.query({
      type: LIST_TASK_EVENTS_QUERY,
      payload: { taskId: root },
    });
    const activity = listTaskEventsResultSchema
      .parse(result)
      .events.find(({ kind }) => kind === "sub_tasks_added");
    const child =
      activity?.payload && "subTasks" in activity.payload
        ? activity.payload.subTasks[0]
        : undefined;
    if (!child || !activity?.toValue)
      throw new Error("The Workspace did not record the conversion.");
    await expect(taskMentions(member)).toHaveAttribute("data-mention-id", child.id);

    const editorRoom = formatTaskDescriptionRoomId(child.id);
    const pushed = await fixture.service.fetch(
      collabRoomSyncPath(fixture.workspace.id, editorRoom),
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${fixture.owner.sessionToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          update: Buffer.from(markdownToYjsState("Work saved by another member")).toString(
            "base64",
          ),
        }),
      },
    );
    expect(pushed.status).toBe(200);
    expect(await pushed.json()).toMatchObject({ pushed: true });
    const task = await fixture.client.query({
      type: GET_TASK_CONTEXT_QUERY,
      payload: { taskId: child.id },
    });
    expect(task.result).toMatchObject({ task: { descriptionMarkdown: "" } });
    const undone = await fixture.service.fetch(
      collabDescriptionConversionPath(fixture.workspace.id, formatTaskDescriptionRoomId(root)),
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${fixture.member.sessionToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ action: "undo", operationId: activity.toValue }),
      },
    );
    expect(undone.status).toBe(200);
    expect(await undone.json()).toEqual({
      kind: "rejected",
      message: `Could not undo. Someone edited ${child.identifier}. Nothing was changed.`,
    });
    await expect(taskMentions(member)).toHaveAttribute("data-mention-id", child.id);
  } finally {
    await fixture.dispose();
  }
});
