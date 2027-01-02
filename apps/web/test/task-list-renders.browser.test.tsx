import "./component-renders.ts";
import { cleanup, screen } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { userEvent } from "vitest/browser";

import { TaskListCanvasRow, TaskListItemRow } from "../src/features/tasks/task-list-canvas-row.tsx";
import {
  createSeededSession,
  makeTask,
  renderList,
} from "../src/features/tasks/task-list-test-fixture.tsx";
import { watchRenders } from "./component-renders.ts";

import "../src/styles.css";

// Render counts do not depend on the speed of the machine, so they can guard the cost of a long list in CI. The time
// budget for 10,000 Tasks is in tooling/tests/workspace-task-scroll.spec.ts.

const ROW_HEIGHT = 36;

let session: Awaited<ReturnType<typeof createSeededSession>>["session"];
let list: HTMLElement;

const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));

const activeRow = () =>
  list.querySelector('[data-slot="task-row"][data-selected="true"]')?.getAttribute("data-task-id");

/** Another test may have left the pointer where the list comes, and the row under the pointer is active. */
async function movePointerAway() {
  const corner = document.body.appendChild(document.createElement("div"));
  Object.assign(corner.style, { position: "fixed", right: "0", bottom: "0", padding: "4px" });
  await userEvent.hover(corner);
  corner.remove();
}

/** Shows 300 Tasks in a list that is 640 px high with its toolbar. */
async function openTaskList() {
  await movePointerAway();
  localStorage.clear();
  const tasks = Array.from({ length: 300 }, (_, index) =>
    makeTask({
      id: `t-${String(index)}`,
      number: index + 1,
      identifier: `PAY-${String(index + 1)}`,
      title: `Task ${String(index + 1)}`,
      assignee: { kind: "member", accountId: "acc-zio" },
    }),
  );
  ({ session } = await createSeededSession({ tasks }));
  const { container } = renderList({ session });
  Object.assign(container.style, { display: "flex", flexDirection: "column", height: "640px" });
  list = await screen.findByRole("region", { name: "Task groups" });
  // The list measures its viewport and mounts the rows for it.
  await expect.poll(() => list.clientHeight).toBeLessThan(640);
  await expect.poll(activeRow).toBeTruthy();
  for (let settled = 0; settled < 5; settled += 1) await frame();
}

afterEach(async () => {
  // A list opens again where it was left, and the next test starts at the top.
  list.scrollTop = 0;
  await frame();
  cleanup();
  session.close();
});

test("scrolling the Task List renders only the rows that come into view", async () => {
  await openTaskList();
  const rows = watchRenders(TaskListCanvasRow);
  const contents = watchRenders(TaskListItemRow);
  for (let step = 0; step < 40; step += 1) {
    list.scrollTop += ROW_HEIGHT;
    await frame();
  }
  await frame();
  expect(list.scrollTop).toBe(40 * ROW_HEIGHT);
  const { mounted, again } = rows();
  expect(mounted).toBeGreaterThan(30);
  expect(again).toEqual([]);
  expect(contents().again).toEqual([]);
});

test("moving the active row renders the row that loses it and the row that gains it", async () => {
  await openTaskList();
  const before = activeRow();
  const rows = watchRenders(TaskListCanvasRow);
  const contents = watchRenders(TaskListItemRow);
  await userEvent.keyboard("j");
  await expect.poll(activeRow).not.toBe(before);
  await frame();
  const { again } = contents();
  expect(again).toHaveLength(2);
  expect(new Set(again)).toEqual(new Set([before, activeRow()]));
  expect(rows().again).toEqual([]);
});
