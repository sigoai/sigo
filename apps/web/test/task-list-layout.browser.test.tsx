import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { userEvent } from "vitest/browser";

import { ListGroupDragNote } from "../src/features/tasks/task-list-drag-feedback.tsx";
import { TaskListGroupHeader } from "../src/features/tasks/task-list-group-header.tsx";
import {
  createSeededSession,
  makeLabel,
  makeStatus,
  makeTask,
  renderList,
} from "../src/features/tasks/task-list-test-fixture.tsx";

import "../src/styles.css";

// What a Task row and a group heading look like (Design Decision 0264). Only a real browser lays text out.

let session: Awaited<ReturnType<typeof createSeededSession>>["session"] | undefined;

afterEach(() => {
  cleanup();
  session?.close();
  session = undefined;
  document.documentElement.style.fontSize = "";
});

async function openTaskList() {
  localStorage.clear();
  const row = (number: number, statusId: string) =>
    makeTask({
      id: `t-${String(number)}`,
      number,
      identifier: `PAY-${String(number)}`,
      title: `Task ${String(number)}`,
      statusId,
      labelIds: ["bug"],
    });
  ({ session } = await createSeededSession({
    tasks: [
      row(7, "status_in_progress"),
      row(1538, "status_in_progress"),
      row(123_456, "status_planned"),
    ],
    labels: [makeLabel("bug", "Bug")],
  }));
  const { container } = renderList({ session });
  Object.assign(container.style, { display: "flex", flexDirection: "column", height: "640px" });
  await screen.findByRole("link", { name: /Task 7/ });
}

const box = (element: Element | null | undefined) => {
  if (!element) throw new Error("The element is not on the page.");
  return element.getBoundingClientRect();
};
const rows = () => [...document.querySelectorAll('[data-slot="task-row"]')];
const heading = (name: string) =>
  screen.getByRole("heading", { level: 2, name: new RegExp(`${name}$|${name} ?\\d+$`) });

test.each(["16px", "20px"])(
  "a long number is one line and titles stay in line at %s",
  async (size) => {
    document.documentElement.style.fontSize = size;
    await openTaskList();
    const numbers = rows().map((row) => row.querySelector('[data-slot="task-row-number"]'));
    expect(numbers).toHaveLength(3);
    for (const number of numbers) {
      const text = document.createRange();
      text.selectNodeContents(number!);
      expect(text.getClientRects()).toHaveLength(1);
      expect(text.getBoundingClientRect().right).toBeLessThanOrEqual(box(number).right + 0.5);
    }
    const titles = rows().map((row) => box(row.querySelector("a")).left);
    expect(new Set(titles.map(Math.round)).size).toBe(1);
  },
);

test("a group heading is closer to its own rows than to the group above", async () => {
  await openTaskList();
  const [, lastInProgress, firstTodo] = rows();
  const todo = box(heading("Todo"));
  expect(todo.top - box(lastInProgress).bottom).toBe(10);
  expect(box(firstTodo).top - todo.bottom).toBe(0);
  expect(getComputedStyle(heading("Todo")).backgroundColor).toBe("rgba(0, 0, 0, 0)");
});

test("the label button and the heading checkbox come with the pointer and move nothing", async () => {
  await openTaskList();
  const row = rows()[1]!;
  const tag = row.querySelector('[aria-label="Change labels"]')!;
  const checkbox = screen.getByRole("checkbox", { name: "Select all in Todo" });
  await userEvent.hover(document.querySelector('[data-slot="task-list-header"]')!);
  const before = box(row.querySelector("a")).width;
  expect(getComputedStyle(tag).opacity).toBe("0");
  expect(getComputedStyle(checkbox).opacity).toBe("0");
  await userEvent.hover(row);
  await expect.poll(() => getComputedStyle(tag).opacity).toBe("1");
  expect(box(row.querySelector("a")).width).toBe(before);
  await userEvent.hover(heading("Todo"));
  await expect.poll(() => getComputedStyle(checkbox).opacity).toBe("1");
});

test("Last change is off until Display shows it", async () => {
  await openTaskList();
  expect(rows()[0]).not.toHaveTextContent("10m");
  await userEvent.click(screen.getByRole("button", { name: "Display" }));
  await userEvent.click(screen.getByRole("menuitemcheckbox", { name: "Last change" }));
  await expect.poll(() => rows()[0]?.textContent).toContain("10m");
});

test.each(["open-header", "closed-header"] as const)(
  "what a drop would do is in line with the heading (%s)",
  (kind) => {
    const group = {
      statusId: "status_planned",
      name: "Todo",
      label: "Todo",
      category: "unstarted",
      status: makeStatus({
        id: "status_planned",
        name: "Todo",
        category: "unstarted",
        position: 0,
      }),
      count: 1,
      viewCount: 1,
      tasks: [],
      isClosed: kind === "closed-header",
      defaultFolded: kind === "closed-header",
    } as const;
    render(
      <div style={{ position: "relative" }}>
        <TaskListGroupHeader
          item={kind === "open-header" ? { kind, group } : { kind, group, expanded: false }}
          onToggleClosed={() => undefined}
        />
        <ListGroupDragNote
          folded={kind === "closed-header"}
          target={false}
          result={undefined}
          sortedSource
          ordering="priority"
          onSwitchToManual={undefined}
        />
      </div>,
    );
    const middle = (element: Element | null) => box(element).top + box(element).height / 2;
    expect(middle(screen.getByText(/Sorted by/))).toBeCloseTo(middle(screen.getByText("Todo")), 0);
  },
);
