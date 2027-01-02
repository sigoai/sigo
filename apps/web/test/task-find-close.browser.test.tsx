import { tasksCollectionDescriptor } from "@sigo/tasks/client";
import {
  DEFAULT_TASK_VIEW_DEFINITION,
  TASKS_COLLECTION,
  UPDATE_TASK_MUTATION,
  type TaskRow,
} from "@sigo/tasks/contract";
import { act, cleanup, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";

import { startShortcuts } from "../src/features/keyboard/shortcuts.ts";
import {
  createSeededSession,
  makeLabel,
  makeTask,
  NOW,
  renderList,
} from "../src/features/tasks/task-list-test-fixture.tsx";

import "../src/styles.css";

// What the keys act on after Find in view (Design Decision 0281), when the found Task folds away or leaves the Kanban.

let session: Awaited<ReturnType<typeof createSeededSession>>["session"] | undefined;
let stopShortcuts: (() => void) | undefined;

beforeEach(async () => {
  await page.viewport(1200, 800);
  localStorage.clear();
  stopShortcuts = startShortcuts();
});

afterEach(() => {
  cleanup();
  stopShortcuts?.();
  session?.close();
  session = undefined;
});

const task = (number: number, title: string, change: Partial<TaskRow> = {}) =>
  makeTask({
    id: `t-${String(number)}`,
    number,
    identifier: `PAY-${String(number)}`,
    title,
    ...change,
  });
const TASKS = [
  ...Array.from({ length: 60 }, (_, index) => task(index + 1, `Plain ${String(index + 1)}`)),
  task(70, "Finished export", { statusId: "status_accepted", labelIds: ["bug"] }),
  task(71, "Dropped import", { statusId: "status_canceled" }),
];

const field = () => screen.queryByRole<HTMLInputElement>("searchbox", { name: "Find in view" });
const result = () =>
  document.getElementById("task-find-result")?.closest<HTMLElement>("[data-task-id]");
const rowIds = () =>
  [...document.querySelectorAll<HTMLElement>('[data-slot="task-row"]')].map(
    ({ dataset }) => dataset["taskId"],
  );
const openField = () => userEvent.click(screen.getByRole("button", { name: "Find in view" }));
/** Longer than the page waits for a card that gets the focus. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 800));

async function open({ kanban }: { readonly kanban: boolean }) {
  ({ session } = await createSeededSession({
    tasks: TASKS,
    labels: [makeLabel("bug", "Bug")],
    views: [
      {
        id: "board",
        name: "Board",
        visibility: "workspace",
        // A finished Task has a card here only while it is found.
        definition: {
          ...DEFAULT_TASK_VIEW_DEFINITION,
          layout: "kanban",
          grouping: "label",
          ordering: "created",
        },
        sortKey: "V",
        createdBy: "acc-zio",
        updatedBy: "acc-zio",
        createdAt: NOW,
        updatedAt: NOW,
      },
    ],
  }));
  const { container } = renderList({ session });
  Object.assign(container.style, {
    display: "flex",
    flexDirection: "column",
    height: "640px",
    width: "1100px",
  });
  await screen.findByRole("button", { name: "Find in view" });
  await userEvent.click(
    await screen.findByRole("button", { name: kanban ? "Board" : "All tasks" }),
  );
  await openField();
}

function deletedIds() {
  const rows = session?.getCollection(tasksCollectionDescriptor);
  return TASKS.filter(({ id }) => {
    const row = rows?.get(id);
    return !row || row.deletedAt;
  }).map(({ id }) => id);
}

const deleteKey = () => userEvent.keyboard("{Control>}{Backspace}{/Control}");

test("the group of a finished Task that was found stays open, and the keys act on that Task", async () => {
  await open({ kanban: false });
  await userEvent.keyboard("finished export");
  await expect.poll(rowIds).toEqual(["t-70"]);
  await userEvent.keyboard("{Escape}");
  await expect.poll(field).toBeNull();
  await expect.poll(rowIds).toContain("t-70");
  // The other finished group was not open before, and is not now.
  expect(rowIds()).not.toContain("t-71");
  await deleteKey();
  await expect.poll(deletedIds).toEqual(["t-70"]);
});

test("no row is active once the active Task has left the List, until an arrow key", async () => {
  await open({ kanban: false });
  await userEvent.keyboard("plain 30");
  await expect.poll(rowIds).toEqual(["t-30"]);
  await userEvent.keyboard("{Escape}");
  await expect.poll(() => rowIds().length).toBeGreaterThan(1);
  await deleteKey();
  await expect.poll(deletedIds).toEqual(["t-30"]);
  await expect.poll(rowIds).not.toContain("t-30");
  await deleteKey();
  await settle();
  expect(deletedIds()).toEqual(["t-30"]);
  await userEvent.keyboard("{ArrowDown}");
  await deleteKey();
  await expect.poll(() => deletedIds().length).toBe(2);
});

test("a card that left the Kanban takes the focus neither from a field that opened again nor its letters", async () => {
  await open({ kanban: true });
  await userEvent.keyboard("finished export");
  await expect.poll(() => result()?.dataset["taskId"]).toBe("t-70");
  await userEvent.keyboard("{Escape}");
  await openField();
  await settle();
  expect(field()).toHaveFocus();
  await userEvent.keyboard("plain 12");
  expect(field()).toHaveValue("plain 12");
});

test("no other card gets the focus for one that left the Kanban", async () => {
  await open({ kanban: true });
  await userEvent.keyboard("finished export");
  await expect.poll(() => result()?.dataset["taskId"]).toBe("t-70");
  await userEvent.keyboard("{Escape}");
  await settle();
  expect(screen.getByRole("region", { name: "Task Kanban" })).toHaveFocus();
});

test("the next find brings its result into view after a card that left the Kanban", async () => {
  await open({ kanban: true });
  await userEvent.keyboard("finished export");
  await expect.poll(() => result()?.dataset["taskId"]).toBe("t-70");
  await userEvent.keyboard("{Escape}");
  await settle();
  await openField();
  await userEvent.keyboard("plain");
  for (let step = 0; step < 25; step += 1) await userEvent.keyboard("{ArrowDown}");
  await expect
    .poll(() => {
      const place = result()?.getBoundingClientRect();
      const board = screen.getByRole("region", { name: "Task Kanban" }).getBoundingClientRect();
      return place && place.top >= board.top && place.bottom <= board.bottom;
    })
    .toBe(true);
});

test("a change elsewhere does not scroll the column back to a card that has the focus already", async () => {
  await open({ kanban: true });
  await userEvent.keyboard("plain");
  for (let step = 0; step < 30; step += 1) await userEvent.keyboard("{ArrowDown}");
  await expect.poll(result).toBeTruthy();
  document.getElementById("task-find-result")?.focus();
  await userEvent.keyboard("{Escape}");
  await settle();
  const column = [
    ...screen.getByRole("region", { name: "Task Kanban" }).querySelectorAll<HTMLElement>("*"),
  ].find(
    (element) =>
      element.scrollHeight > element.clientHeight + 100 &&
      getComputedStyle(element).overflowY === "auto",
  );
  column?.scrollTo(0, 0);
  await expect.poll(() => column?.scrollTop).toBe(0);
  act(
    () =>
      void session?.mutate({
        mutationId: crypto.randomUUID(),
        type: UPDATE_TASK_MUTATION,
        payload: { id: "t-3" },
        optimistic: [{ collection: TASKS_COLLECTION, op: "upsert", item: task(3, "Plain three") }],
      }),
  );
  await settle();
  expect(column?.scrollTop).toBe(0);
});
