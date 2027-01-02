import { DEFAULT_TASK_VIEW_DEFINITION } from "@sigo/tasks/contract";
import { cleanup, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "vitest";
import { cdp, page, userEvent } from "vitest/browser";

import { startShortcuts } from "../src/features/keyboard/shortcuts.ts";
import {
  createSeededSession,
  makeLabel,
  makeTask,
  NOW,
  renderList,
} from "../src/features/tasks/task-list-test-fixture.tsx";

import "../src/styles.css";

// Find in view (Design Decision 0281) where only a real browser can tell: room, scrolling and an input method.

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

const LABELS = ["Api", "Checkout", "Payouts"].map((name) => makeLabel(name.toLowerCase(), name));

async function open({ width = 1100, kanban = false } = {}) {
  const tasks = Array.from({ length: 120 }, (_, index) => {
    const number = index + 1;
    return makeTask({
      id: `t-${String(number)}`,
      number,
      identifier: `PAY-${String(number)}`,
      title: number === 90 ? "\u9000\u6b3e\u5931\u8d25" : `Task ${String(number)}`,
      statusId: number % 2 ? "status_planned" : "status_in_progress",
      ...(number === 61 && {
        labelIds: ["api", "checkout", "payouts"],
        descriptionMarkdown: "Ask for the provider secret again when it ends.",
      }),
    });
  });
  ({ session } = await createSeededSession({
    tasks,
    labels: LABELS,
    views: [
      {
        id: "board",
        name: "Board",
        visibility: "workspace",
        definition: { ...DEFAULT_TASK_VIEW_DEFINITION, layout: "kanban" },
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
  // The View that was open last is kept between tests.
  await userEvent.click(
    await screen.findByRole("button", { name: kanban ? "Board" : "All tasks" }),
  );
  container.style.width = `${String(width)}px`;
  await userEvent.click(screen.getByRole("button", { name: "Find in view" }));
}

const field = () => screen.getByRole<HTMLInputElement>("searchbox", { name: "Find in view" });
const active = () => document.getElementById(field().getAttribute("aria-activedescendant") ?? "");
const rows = () => [...document.querySelectorAll<HTMLElement>('[data-slot="task-row"]')];

function expectInside(element: Element | null, area: Element) {
  const inner = element?.getBoundingClientRect();
  const outer = area.getBoundingClientRect();
  expect(inner?.top).toBeGreaterThanOrEqual(outer.top);
  expect(inner?.bottom).toBeLessThanOrEqual(outer.bottom);
  expect(inner?.left).toBeGreaterThanOrEqual(outer.left);
  expect(inner?.right).toBeLessThanOrEqual(outer.right);
}

test("the active result stays in sight while the arrows go down a long List", async () => {
  await open();
  await userEvent.keyboard("task");
  const list = screen.getByRole("region", { name: "Task groups" });
  for (let step = 0; step < 30; step += 1) await userEvent.keyboard("{ArrowDown}");
  await expect.poll(() => active()?.getAttribute("aria-label")).toBeTruthy();
  expect(list.scrollTop).toBeGreaterThan(0);
  expectInside(active(), list);
  expect(field()).toHaveFocus();
});

test("a description has its own line in a higher row, and a matched label is always shown", async () => {
  await open({ width: 620 });
  await userEvent.keyboard("provider secret");
  await expect.poll(() => rows().length).toBe(1);
  expect(rows()[0]?.getBoundingClientRect().height).toBe(54);
  await userEvent.clear(field());
  await userEvent.keyboard("payouts");
  await expect.poll(() => rows()[0]?.getBoundingClientRect().height).toBe(36);
  // This narrow row has no room for labels, but the one that was asked for.
  const row = within(rows()[0]!);
  expect(row.getByText("Payouts")).toBeVisible();
  expect(row.getByText("Api")).not.toBeVisible();
});

test.each([1100, 720, 420])("the field has room in a toolbar %i px wide", async (width) => {
  await open({ width });
  await userEvent.keyboard("task");
  const toolbar = document.querySelector('[data-slot="task-list-header"]')!;
  expect(field().closest('[role="search"]')!.getBoundingClientRect().width).toBeGreaterThanOrEqual(
    128,
  );
  expectInside(screen.getByRole("button", { name: "Close Find in view" }), toolbar);
  const tabs = screen.getByRole("navigation", { name: "Views" }).getBoundingClientRect();
  const place = field().closest('[role="search"]')!.getBoundingClientRect();
  expect(place.left >= tabs.right || place.top >= tabs.bottom).toBe(true);
  const addView = screen.getByRole("button", { name: "New View" }).getBoundingClientRect();
  expect(place.left >= addView.right || place.top >= addView.bottom).toBe(true);
  const filter = screen.getByRole("button", { name: "Filter" }).getBoundingClientRect();
  expect(filter.left).toBeGreaterThanOrEqual(addView.right);
  expectInside(screen.getByRole("button", { name: "Display" }), toolbar);
  expect(screen.getByRole("button", { name: "All tasks" })).toBeVisible();
});

test("the first card comes into view, and the arrows go on to the next column", async () => {
  await open({ width: 500, kanban: true });
  await userEvent.keyboard("task 1");
  const board = screen.getByRole("region", { name: "Task Kanban" });
  const seen = new Set<string | undefined>();
  for (let step = 0; step < 40; step += 1) {
    await expect.poll(active).toBeTruthy();
    await expect
      .poll(() => {
        const card = active()?.getBoundingClientRect();
        const area = board.getBoundingClientRect();
        return card && card.left >= area.left && card.right <= area.right && card.top >= area.top;
      })
      .toBe(true);
    seen.add(active()?.closest<HTMLElement>("section[aria-label]")?.ariaLabel ?? undefined);
    await userEvent.keyboard("{ArrowDown}");
  }
  expect(seen.size).toBe(2);
});

test("an input method composes a word before the List follows", async () => {
  await open();
  const before = rows().length;
  const session = cdp();
  await session.send("Input.imeSetComposition", {
    text: "\u9000\u6b3e",
    selectionStart: 2,
    selectionEnd: 2,
  });
  await expect.poll(() => field().value).toBe("\u9000\u6b3e");
  expect(rows()).toHaveLength(before);
  expect(screen.queryByText(/of 120 Tasks/u)).toBeNull();
  await session.send("Input.insertText", { text: "\u9000\u6b3e" });
  await expect.poll(() => field().value).toBe("\u9000\u6b3e");
  await expect.poll(() => rows().map(({ dataset }) => dataset["taskId"])).toEqual(["t-90"]);
});

test.each([
  { kanban: false, name: "List" },
  { kanban: true, name: "Kanban" },
])("the Task that was found is in sight when the field closes, in the $name", async (view) => {
  await open({ kanban: view.kanban, width: 700 });
  await userEvent.keyboard("13");
  await expect.poll(active).toBeTruthy();
  await userEvent.keyboard("{Escape}");
  const area = screen.getByRole("region", { name: view.kanban ? "Task Kanban" : "Task groups" });
  const row = () => document.querySelector('[data-task-id="t-13"]');
  await expect.poll(row).toBeTruthy();
  await expect
    .poll(() => {
      const place = row()?.getBoundingClientRect();
      const { top, bottom } = area.getBoundingClientRect();
      return place && place.top >= top && place.bottom <= bottom;
    })
    .toBe(true);
  // The keys go on from it.
  await expect
    .poll(() =>
      view.kanban ? row()?.contains(document.activeElement) : area === document.activeElement,
    )
    .toBe(true);
});

test("the field names no result that was scrolled out of the page", async () => {
  await open();
  await userEvent.keyboard("task");
  await expect.poll(active).toBeTruthy();
  const list = screen.getByRole("region", { name: "Task groups" });
  list.scrollTo(0, list.scrollHeight);
  await expect.poll(() => field().hasAttribute("aria-activedescendant")).toBe(false);
  await userEvent.keyboard("{ArrowDown}");
  await expect.poll(active).toBeTruthy();
});
