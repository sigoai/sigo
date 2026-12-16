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
  await expect
    .poll(async () => {
      const lastHandle = last ? await last.elementHandle() : null;
      try {
        return await first.evaluate((start, end) => {
          const firstText = document.createTreeWalker(start, NodeFilter.SHOW_TEXT).nextNode();
          const lastText = document.createTreeWalker(end ?? start, NodeFilter.SHOW_TEXT).nextNode();
          const editor = start.closest<HTMLElement>('[contenteditable="true"]');
          if (!firstText || !lastText || !editor || (end && !editor.contains(end))) return false;
          editor.focus();
          const selection = window.getSelection();
          selection?.setBaseAndExtent(firstText, 0, lastText, lastText.textContent?.length ?? 0);
          return true;
        }, lastHandle);
      } finally {
        await lastHandle?.dispose();
      }
    })
    .toBe(true);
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
    await expect(page.getByRole("group", { name: "Sub-task composer" })).toHaveCount(0);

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

test("Converts a distinct phrase after an earlier conversion shifts its offsets", async ({
  browser,
}) => {
  const fixture = await startProjectAcceptance(browser, "web");
  try {
    const taskId = crypto.randomUUID();
    const first = "A particularly long phrase";
    const second = "A distinct phrase";
    await fixture.client.mutate({
      mutationId: crypto.randomUUID(),
      type: CREATE_TASK_MUTATION,
      payload: {
        id: taskId,
        title: "Convert two phrases",
        descriptionSource: "markdown",
        descriptionMarkdown: `**${first}** and **${second}**`,
      },
    });
    const page = await fixture.openMember();
    await openTask(page);
    for (const [index, phrase] of [first, second].entries()) {
      await selectText(description(page).getByText(phrase, { exact: true }));
      await convert(page).click();
      await expect(taskMentions(page)).toHaveCount(index + 1);
    }
    const titles = (await readCreated(fixture, taskId)).flat().map(({ title }) => title);
    expect(titles.toSorted()).toEqual([second, first]);
  } finally {
    await fixture.dispose();
  }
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
        await selectText(description(page).getByText("Show the card form", { exact: true }));
        await expect(convert(page)).toBeVisible();
        await convert(page).click();
      }
      await expect.poll(() => ownerReady && memberReady).toBe(true);
      await expect.poll(() => readCreated(fixture, root)).toHaveLength(1);
      releaseOwner();
      await expect(taskMentions(owner)).toHaveCount(1);
      releaseMember();
      await expect(taskMentions(member)).toHaveCount(1, { timeout: 20_000 });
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
    await expect(taskMentions(member)).toHaveCount(1, { timeout: 20_000 });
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

for (const platform of ["web", "desktop"] as const) {
  test(`Two members and a Guest follow the same sub-task lifecycle${platform === "desktop" ? " @desktop" : ""}`, async ({
    browser,
  }) => {
    test.skip(platform === "desktop" && process.env.SIGO_TEST_DESKTOP !== "1", "Requires Electron");
    test.setTimeout(150_000);
    const fixture = await startProjectAcceptance(browser, platform);
    try {
      await seed(fixture);
      const [owner, member, guest] = await Promise.all([
        fixture.openOwner(),
        fixture.openMember(),
        fixture.openGuest(),
      ]);
      await Promise.all([owner, member, guest].map((page) => openTask(page)));
      const section = (page: Page) => page.getByRole("region", { name: "Sub-tasks", exact: true });
      const child = (page: Page, title: string) =>
        section(page).getByRole("button", { name: title, exact: true });
      const composer = (page: Page) => page.getByRole("textbox", { name: "Sub-task title" });
      const root = (page: Page) => page.getByRole("heading", { name: "Fix Safari checkout" });
      const peers = [owner, guest];
      const budget = { timeout: 1_000 };
      const timings: Record<string, number> = {};

      async function observe(
        action: string,
        write: () => Promise<void>,
        read: (page: Page) => Promise<void>,
        readers = peers,
      ) {
        const start = performance.now();
        await write();
        await Promise.all(readers.map(read));
        const elapsed = Math.round(performance.now() - start);
        timings[action] = elapsed;
        expect.soft(elapsed, `${action} reaches both peers within 1 s`).toBeLessThanOrEqual(1_000);
      }

      await expect(guest.getByRole("button", { name: "Add sub-tasks" })).toHaveCount(0);
      await guest.keyboard.press(`${projectMod}+Shift+O`);
      await expect(composer(guest)).toHaveCount(0);

      await member.keyboard.press(`${projectMod}+Shift+O`);
      await expect(composer(member)).toBeFocused();
      await composer(member).fill("Inline verification");
      await observe(
        "inline creation",
        () => composer(member).press(`${projectMod}+Enter`),
        (page) => expect(child(page, "Inline verification")).toBeVisible(budget),
      );

      await member.keyboard.press(`${projectMod}+Shift+O`);
      await composer(member).evaluate((input) => {
        const clipboardData = new DataTransfer();
        clipboardData.setData("text/plain", "- Paste verification\n  - 核对结果");
        input.dispatchEvent(
          new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData }),
        );
      });
      await expect(member.getByRole("checkbox", { name: "Create 核对结果" })).toBeChecked();
      await observe(
        "paste",
        () => member.getByRole("button", { name: "Create 2 sub-tasks" }).press("Enter"),
        (page) => expect(child(page, "Paste verification")).toBeVisible(budget),
      );

      await selectText(description(member).getByText("Show the card form", { exact: true }));
      await expect(convert(member)).toBeVisible();
      await observe(
        "conversion",
        () => member.keyboard.press(`${projectMod}+Shift+O`),
        (page) => expect(child(page, "Show the card form")).toBeVisible(budget),
      );
      await expect(taskMentions(owner)).toHaveCount(1);
      await expect(convert(guest)).toHaveCount(0);
      await expect(section(guest).locator('[draggable="true"]')).toHaveCount(0);

      const names = (page: Page) =>
        section(page)
          .locator('[data-slot="sub-task-row"] button[title]')
          .filter({
            hasText: /^(Paste verification|Inline verification|Show the card form)$/,
          });
      await observe(
        "reorder",
        () => child(member, "Inline verification").press("Alt+ArrowDown"),
        (page) =>
          expect(names(page)).toHaveText(
            ["Paste verification", "Inline verification", "Show the card form"],
            budget,
          ),
      );
      await expect(section(member).getByRole("status")).toHaveText(
        "Inline verification moved to position 2 of 3.",
      );
      await expect(child(member, "Inline verification")).toBeFocused();

      await child(member, "Inline verification").press("Enter");
      await member.keyboard.press("Shift+P");
      const picker = member.getByRole("dialog", { name: "Sub-task of..." });
      const parentSearch = picker.getByRole("combobox");
      await parentSearch.fill("PAY-3");
      await expect(
        picker.getByRole("option", { name: /^PAY-3 .*Paste verification/ }),
      ).toHaveAttribute("aria-selected", "true");
      await observe(
        "nest",
        () => parentSearch.press("Enter"),
        (page) => expect(child(page, "Inline verification")).toHaveCount(0, budget),
      );
      for (const page of peers) {
        const expand = section(page).getByRole("button", { name: "Expand Paste verification" });
        await expect(expand).toHaveAttribute("aria-expanded", "false");
        await expand.press("Enter");
        await expect(
          section(page).getByRole("button", { name: "Collapse Paste verification" }),
        ).toHaveAttribute("aria-expanded", "true");
        await expect(child(page, "Inline verification")).toBeVisible();
      }

      await openTask(member);
      await member
        .getByRole("button", { name: "Status: Planned", exact: true })
        .first()
        .press("Enter");
      await member.getByRole("menuitem", { name: "Accepted", exact: true }).press("Enter");
      await observe(
        "complete all",
        () => member.getByRole("button", { name: "Complete all", exact: true }).press("Enter"),
        (page) =>
          expect(
            section(page).getByRole("button", { name: "2/2 sub-tasks completed" }),
          ).toBeVisible(budget),
      );

      await member.getByRole("button", { name: "More actions", exact: true }).press("Enter");
      await observe(
        "delete",
        () => member.getByRole("menuitem", { name: /Delete Task/ }).press("Enter"),
        (page) =>
          expect(page.getByRole("heading", { name: "PAY-1 was deleted" })).toBeVisible(budget),
      );
      await expect(guest.getByRole("button", { name: /^Restore/ })).toHaveCount(0);
      const deletedChildUrl = new URL(member.url());
      deletedChildUrl.searchParams.set("task", "PAY-2");
      await member.goto(deletedChildUrl.href);
      await expect(member.getByRole("heading", { name: "Deleted with PAY-1" })).toBeVisible();
      await observe(
        "restore",
        () => owner.getByRole("button", { name: "Restore PAY-1 and 4 sub-tasks" }).press("Enter"),
        (page) =>
          expect(
            page === member
              ? page.getByRole("heading", { name: "Inline verification" })
              : root(page),
          ).toBeVisible(budget),
        [member, guest],
      );
      console.log("SIGO-893_SUB_TASK_CONVERGENCE=" + JSON.stringify({ platform, ...timings }));
    } finally {
      await fixture.dispose();
    }
  });
}
