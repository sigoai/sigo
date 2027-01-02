import {
  ALL_TASKS_VIEW,
  DEFAULT_TASK_VIEW_DEFINITION,
  TASKS_COLLECTION,
  UPDATE_TASK_MUTATION,
  type TaskRow,
  type TaskViewDefinition,
  type TaskViewRow,
} from "@sigo/tasks/contract";
import type { WorkspaceSyncSession } from "@sigo/workspaces/headless";
import { act, cleanup, createEvent, fireEvent, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { createDesktopHost, type DesktopHost } from "../desktop-host/desktop-host.ts";
import { startShortcuts } from "../keyboard/shortcuts.ts";
import { keepUnsavedTaskView } from "./task-display-preferences.ts";
import {
  createSeededSession,
  makeLabel,
  makeTask,
  NOW,
  renderList,
} from "./task-list-test-fixture.tsx";
import type { TaskViewLink } from "./use-task-view.ts";

const sessions: WorkspaceSyncSession[] = [];

let stopShortcuts: (() => void) | undefined;

beforeEach(() => {
  stopShortcuts = startShortcuts();
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  cleanup();
  stopShortcuts?.();
  for (const session of sessions) session.close();
  sessions.length = 0;
  localStorage.clear();
});

function task(number: number, title: string, change: Partial<TaskRow> = {}): TaskRow {
  return makeTask({
    id: `t-${String(number)}`,
    number,
    identifier: `PAY-${String(number)}`,
    title,
    ...change,
  });
}

const TASKS = [
  task(45, "Payout limits per country", { priority: "high", labelIds: ["bug"] }),
  task(46, "Retry a failed payout", { priority: "low" }),
  task(47, "Dark receipts", { statusId: "status_backlog", labelIds: ["payouts"] }),
  task(48, "Write the launch note"),
  task(49, "Payout export", { statusId: "status_accepted" }),
  task(50, "Rotate keys", { descriptionMarkdown: "The provider secret of payout 45 ends soon." }),
  task(51, "Old receipts", { statusId: "status_accepted" }),
];

function view(id: string, name: string, definition: Partial<TaskViewDefinition>): TaskViewRow {
  return {
    id,
    name,
    visibility: "workspace",
    definition: { ...DEFAULT_TASK_VIEW_DEFINITION, ...definition },
    sortKey: id,
    createdBy: "acc-zio",
    updatedBy: "acc-zio",
    createdAt: NOW,
    updatedAt: NOW,
  };
}

const VIEWS = [
  view("board", "Board", { layout: "kanban" }),
  view("bugs", "Open bugs", { filters: { labels: { any: ["bug"], all: [], none: [] } } }),
];

async function open(openView?: string, viewLink?: TaskViewLink, desktopHost?: DesktopHost) {
  const { session } = await createSeededSession({
    tasks: TASKS,
    labels: [makeLabel("bug", "Bug"), makeLabel("payouts", "Payouts")],
    views: VIEWS,
  });
  sessions.push(session);
  const onOpenTask = vi.fn<(task: TaskRow) => void>();
  renderList({
    session,
    onOpenTask,
    ...(viewLink && { viewLink }),
    ...(desktopHost && { desktopHost }),
  });
  const user = userEvent.setup();
  if (openView) await user.click(screen.getByRole("button", { name: openView }));
  return { user, onOpenTask };
}

const POSITION = { workspaceId: "ws-pay", view: "all", find: "payout", left: 0, top: 0 };
const field = () => screen.getByRole("searchbox", { name: "Find in view" });
const titles = () =>
  [...document.querySelectorAll<HTMLElement>("[data-task-id] a")].map(
    (link) => /PAY-\d+/.exec(link.getAttribute("aria-label") ?? link.textContent)?.[0] ?? "",
  );
const rows = () =>
  [...document.querySelectorAll<HTMLElement>('[data-slot="task-row"]')].map(
    ({ dataset }) => dataset["taskId"],
  );
const activeTask = () =>
  document
    .getElementById(field().getAttribute("aria-activedescendant") ?? "")
    ?.closest<HTMLElement>("[data-task-id]")?.dataset["taskId"];
const marks = () => [...document.querySelectorAll("mark")].map(({ textContent }) => textContent);

it("opens with Command+F on a Mac, where a terminal finds with the same key", async () => {
  const agent = vi
    .spyOn(navigator, "userAgent", "get")
    .mockReturnValue("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/140.0.0.0");
  try {
    const { user } = await open();
    await user.keyboard("{Meta>}f{/Meta}");
    expect(field()).toHaveFocus();
  } finally {
    agent.mockRestore();
  }
});

it("finds, moves, opens and closes with the keyboard alone, and folds the groups again", async () => {
  const { user, onOpenTask } = await open();
  const before = rows();
  const done = screen.getByRole("button", { name: /Done/u });
  expect(done).toHaveAttribute("aria-expanded", "false");

  await user.keyboard("{Control>}f{/Control}");
  expect(field()).toHaveFocus();
  const results = document.getElementById(field().getAttribute("aria-controls") ?? "");
  expect(results).toContainElement(screen.getByRole("region", { name: "Task groups" }));
  await user.keyboard("payout");

  // A finished one counts too, and its group is open. The label `Payouts` matches as well.
  expect(new Set(rows())).toEqual(new Set(["t-45", "t-46", "t-47", "t-49"]));
  expect(screen.getByText("4 of 7 Tasks")).toBeInTheDocument();
  expect(screen.getByText("1 / 2")).toBeVisible();
  expect(marks()).toEqual(expect.arrayContaining(["Payout", "payout"]));
  const order = rows();
  expect(activeTask()).toBe(order[0]);

  await user.keyboard("{ArrowDown}");
  expect(activeTask()).toBe(order[1]);
  expect(field()).toHaveFocus();
  await user.keyboard("{Enter}");
  expect(onOpenTask).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: order[1] }));

  await user.keyboard("{Escape}");
  expect(screen.queryByRole("searchbox")).toBeNull();
  expect(rows()).toEqual(before);
  expect(screen.getByRole("button", { name: /Done/u })).toHaveAttribute("aria-expanded", "false");
  expect(screen.getByRole("region", { name: "Task groups" })).toHaveFocus();
});

it("makes the Task with exactly this number the active one", async () => {
  const { user } = await open();
  await user.click(screen.getByRole("button", { name: "Find in view" }));
  await user.keyboard("46");
  expect(activeTask()).toBe("t-46");
  await user.clear(field());
  await user.keyboard("pay-47");
  expect(activeTask()).toBe("t-47");
});

it("waits for the word while an input method composes, and leaves its keys to it", async () => {
  const { user, onOpenTask } = await open();
  await user.click(screen.getByRole("button", { name: "Find in view" }));
  const before = rows();
  fireEvent.compositionStart(field());
  const typed = createEvent.input(field(), { target: { value: "payout" } });
  Object.defineProperty(typed, "isComposing", { value: true });
  fireEvent(field(), typed);
  expect(field()).toHaveValue("payout");
  expect(rows()).toEqual(before);
  for (const key of ["Enter", "ArrowDown", "ArrowUp", "Escape"])
    fireEvent.keyDown(field(), { key, isComposing: true });
  expect(onOpenTask).not.toHaveBeenCalled();
  expect(field()).toHaveValue("payout");
  expect(rows()).toEqual(before);

  fireEvent.compositionEnd(field());
  expect(rows()).toHaveLength(4);
});

it("counts what descriptions hold and adds exactly those", async () => {
  const { user } = await open();
  await user.click(screen.getByRole("button", { name: "Find in view" }));
  await user.keyboard("payout");
  await user.click(screen.getByRole("button", { name: "1 more in descriptions" }));
  expect(rows()).toHaveLength(5);
  expect(rows()).toContain("t-50");
  expect(screen.getByText(/The provider secret of/u)).toBeVisible();
  expect(screen.queryByRole("button", { name: /more in descriptions/u })).toBeNull();

  // Nothing else holds these words, so the descriptions are searched at once.
  await user.clear(field());
  await user.type(field(), "provider secret");
  expect(rows()).toEqual(["t-50"]);
  expect(screen.queryByRole("button", { name: /more in descriptions/u })).toBeNull();
});

function link(viewId: string | undefined, findText: string, findScope?: TaskViewLink["findScope"]) {
  return {
    viewId,
    position: undefined,
    remember: vi.fn<TaskViewLink["remember"]>(),
    labelId: undefined,
    statusId: undefined,
    findText,
    findScope,
    keepFindText: vi.fn<TaskViewLink["keepFindText"]>(),
    open: vi.fn<TaskViewLink["open"]>(async () => undefined),
  } satisfies TaskViewLink;
}

it("counts what the View leaves out, and All tasks shows exactly that many more", async () => {
  const bugs = link("bugs", "payout");
  const { user } = await open(undefined, bugs);
  // From a link or after a reload the text is there, and the keyboard goes on in it.
  expect(field()).toHaveValue("payout");
  expect(field()).toHaveFocus();
  expect(rows()).toEqual(["t-45"]);
  expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "3 more in All tasks" }));
  expect(bugs.open).toHaveBeenCalledExactlyOnceWith("all", "payout");

  cleanup();
  await open(undefined, link("all", "payout"));
  expect(rows()).toHaveLength(1 + 3);
});

it("writes each text to the address, and takes one that comes from there", async () => {
  const all = link("all", "");
  const { user } = await open(undefined, all);
  await user.click(screen.getByRole("button", { name: "Find in view" }));
  await user.keyboard("pay");
  // With the View, so that a link shows everyone the same list.
  expect(all.keepFindText.mock.calls.map(([view, text]) => [view, text])).toEqual([
    ["all", "p"],
    ["all", "pa"],
    ["all", "pay"],
  ]);
  // The address has not followed yet: that is no reason to go back to what it says.
  expect(field()).toHaveValue("pay");
});

it("drops the text with the View, and is no change to it", async () => {
  const { user } = await open("Open bugs");
  await user.click(screen.getByRole("button", { name: "Find in view" }));
  await user.keyboard("payout");
  expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "All tasks" }));
  expect(screen.queryByRole("searchbox")).toBeNull();
  expect(rows().length).toBeGreaterThan(1);
});

it("says that nothing matches", async () => {
  const { user } = await open();
  await user.click(screen.getByRole("button", { name: "Find in view" }));
  await user.keyboard("stripe");
  expect(rows()).toEqual([]);
  expect(screen.getAllByText("No Tasks match \u201cstripe\u201d")[0]).toBeVisible();
  expect(screen.getByText("0 / 7")).toBeVisible();
  // Without a palette around the page there is nothing to open.
  expect(screen.queryByRole("button", { name: "Search all Workspaces" })).toBeNull();
});

it("goes on in the Command palette of the Desktop window with the same words", async () => {
  const host = createDesktopHost({
    host: "desktop",
    serviceOrigin: "https://api.sigo.test",
    send: vi.fn(),
    subscribe: () => () => undefined,
  });
  const searchEverywhere = vi.spyOn(host, "searchEverywhere");
  const { user } = await open(undefined, undefined, host);
  await user.click(screen.getByRole("button", { name: "Find in view" }));
  await user.keyboard("stripe ");
  await user.click(screen.getByRole("button", { name: "Search all Workspaces" }));
  expect(searchEverywhere.mock.calls).toEqual([["stripe"]]);
  expect(field()).toHaveValue("stripe ");
  expect(field()).toHaveFocus();
  host.dispose();
});

it("keeps every column of a Kanban where it is, and goes through its cards", async () => {
  const { user, onOpenTask } = await open("Board");
  const board = within(screen.getByRole("region", { name: "Task Kanban" }));
  const columns = () => board.getAllByRole("region").map((column) => column.ariaLabel);
  const before = columns();
  await user.keyboard("{Control>}f{/Control}");
  await user.keyboard("payout");
  expect(columns()).toEqual(before);
  expect(new Set(titles())).toEqual(new Set(["PAY-45", "PAY-46", "PAY-47"]));
  // The folded column of finished Tasks stays folded and says what it holds.
  expect(board.getByRole("button", { name: /Done.*1.*found, show column/u })).toBeVisible();

  const first = activeTask();
  await user.keyboard("{ArrowDown}");
  const second = activeTask();
  expect(second).not.toBe(first);
  await user.keyboard("{Enter}");
  expect(onOpenTask).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: second }));
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("searchbox")).toBeNull();
  expect(columns()).toEqual(before);
});

it("sets the filters of All tasks aside while every Task is searched, and brings them back", async () => {
  const { id, definition } = ALL_TASKS_VIEW;
  const place = { accountId: "acc-zio", workspaceId: "ws-pay", projectId: undefined };
  keepUnsavedTaskView(place, id, { ...definition, filters: { priorities: ["high"] } }, definition);
  await open(undefined, link("all", "payout"));
  expect(rows()).toEqual(["t-45"]);
  cleanup();

  await open(undefined, link("all", "payout", { everyTask: true }));
  expect(rows()).toHaveLength(1 + 3);
  expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
  cleanup();

  await open(undefined, link("all", ""));
  expect(rows()).toEqual(["t-45"]);
});

it("no longer selects a finished Task when its group folds again", async () => {
  const { user } = await open();
  await user.click(screen.getByRole("button", { name: "Find in view" }));
  await user.keyboard("export");
  expect(rows()).toEqual(["t-49"]);
  await user.click(screen.getByRole("checkbox", { name: /PAY-49/u }));
  expect(screen.getByText(/1 selected/u)).toBeVisible();
  await user.clear(field());
  expect(screen.queryByText(/1 selected/u)).toBeNull();
});

it("says that All tasks has more, when only a description there has the text", async () => {
  await open(undefined, link("bugs", "provider secret"));
  expect(screen.getByRole("button", { name: "1 more in All tasks" })).toBeVisible();
  expect(screen.queryByText(/No Tasks match/u)).toBeNull();
});

it("opens the Task with the number also where a folded Kanban column hides it", async () => {
  const { user, onOpenTask } = await open("Board");
  await user.click(screen.getByRole("button", { name: "Find in view" }));
  await user.keyboard("49{Enter}");
  expect(onOpenTask.mock.lastCall?.[0].id).toBe("t-49");
  expect(field()).not.toHaveAttribute("aria-activedescendant");
});

it("turns a pasted tab into a space, which an address can hold", async () => {
  const all = link("all", "");
  const { user } = await open(undefined, all);
  await user.click(screen.getByRole("button", { name: "Find in view" }));
  await user.paste("45\tpayout");
  expect(field()).toHaveValue("45 payout");
  expect(all.keepFindText.mock.lastCall?.[1]).toBe("45 payout");
});

it("keeps the focus in the field after a click on the line, and remembers the descriptions", async () => {
  const all = link("all", "payout");
  const { user } = await open(undefined, all);
  await user.click(screen.getByRole("button", { name: /more in descriptions/u }));
  expect(field()).toHaveFocus();
  expect(all.keepFindText).toHaveBeenLastCalledWith("all", "payout", { descriptions: true });
  const withDescriptions = rows();

  cleanup();
  await open(undefined, link("all", "payout", { descriptions: true }));
  expect(rows()).toEqual(withDescriptions);
});

it("reveals a Kanban result once, so a change elsewhere does not pull the board back", async () => {
  const { user } = await open("Board");
  await user.click(screen.getByRole("button", { name: "Find in view" }));
  await user.keyboard("payout");
  const reveal = vi.mocked(Element.prototype.scrollIntoView);
  expect(reveal).toHaveBeenCalled();
  reveal.mockClear();
  act(() => {
    void sessions.at(-1)?.mutate({
      mutationId: crypto.randomUUID(),
      type: UPDATE_TASK_MUTATION,
      payload: { id: "t-46" },
      optimistic: [
        {
          collection: TASKS_COLLECTION,
          op: "upsert",
          item: task(46, "Retry each failed payout", { priority: "low" }),
        },
      ],
    });
  });
  // The mark splits the title, so the page is searched and not one element.
  await vi.waitFor(() => expect(document.body).toHaveTextContent(/Retry each failed/u));
  expect(reveal).not.toHaveBeenCalled();
});

it("finds in All tasks when an address has a text and no View, whatever was open last", async () => {
  await open("Open bugs");
  cleanup();
  await open(undefined, link(undefined, "payout"));
  expect(screen.getByRole("button", { name: "All tasks" })).toHaveAttribute("aria-current", "page");
  expect(rows()).toHaveLength(4);
});

it.each(["list", "kanban"])("goes on from the result that was opened, in a %s", async (layout) => {
  const viewId = layout === "list" ? "all" : "board";
  const first = link(viewId, "payout");
  const { user, onOpenTask } = await open(undefined, first);
  await user.keyboard("{ArrowDown}{Enter}");
  const opened = onOpenTask.mock.lastCall?.[0].id;
  const result = first.remember.mock.lastCall?.[2];
  expect(result).toBeTruthy();
  cleanup();

  const back = { ...first, position: { ...POSITION, view: viewId, result } };
  const again = await open(undefined, back);
  expect(activeTask()).toBe(opened);
  await again.user.keyboard("{ArrowDown}{Enter}");
  expect(again.onOpenTask.mock.lastCall?.[0].id).not.toBe(opened);
  await again.user.keyboard("{ArrowUp}{Enter}");
  expect(again.onOpenTask.mock.lastCall?.[0].id).toBe(opened);
});

it("has one status region from the start, which says each count and when nothing matches", async () => {
  const { user } = await open();
  await user.click(screen.getByRole("button", { name: "Find in view" }));
  const status = screen.getByRole("status", { name: "Find in view" });
  expect(status).toBeEmptyDOMElement();
  await user.keyboard("payout");
  expect(status).toHaveTextContent("4 of 7 Tasks");
  await user.clear(field());
  await user.keyboard("stripe");
  expect(status).toHaveTextContent("No Tasks match \u201cstripe\u201d");
  expect(screen.getByRole("status", { name: "Find in view" })).toBe(status);
  expect(field()).not.toHaveAttribute("aria-activedescendant");
});

it("has the key only in the tab in front", async () => {
  await open();
  const { session } = await createSeededSession({ tasks: TASKS });
  sessions.push(session);
  renderList({ session, inFront: false });
  await userEvent.setup().keyboard("{Control>}f{/Control}");
  expect(screen.getAllByRole("searchbox", { name: "Find in view" })).toHaveLength(1);
});

it("does not select the word that an input method composes when the key is pressed again", async () => {
  const { user } = await open();
  await user.click(screen.getByRole("button", { name: "Find in view" }));
  await user.keyboard("pay");
  const input = screen.getByRole<HTMLInputElement>("searchbox", { name: "Find in view" });
  const selected = () => input.value.slice(input.selectionStart ?? 0, input.selectionEnd ?? 0);
  fireEvent.compositionStart(input);
  await user.keyboard("{Control>}f{/Control}");
  expect(selected()).toBe("");
  fireEvent.compositionEnd(input);
  await user.keyboard("{Control>}f{/Control}");
  expect(selected()).toBe("pay");
});

it("writes to the address of a saved View that has not loaded yet, and not to that of All tasks", async () => {
  const keepFindText = vi.fn();
  const viewLink: TaskViewLink = {
    viewId: "not-loaded",
    position: undefined,
    remember: vi.fn(),
    findText: "",
    findScope: undefined,
    keepFindText,
    open: () => Promise.resolve(),
  };
  const { user } = await open(undefined, viewLink);
  await user.click(screen.getByRole("button", { name: "Find in view" }));
  await user.type(field(), "p");
  expect(keepFindText.mock.lastCall?.slice(0, 2)).toEqual(["not-loaded", "p"]);
});
