import type { TaskStatusRow } from "@sigo/tasks/contract";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { buildStatusPickerModel, statusPickerCopy } from "./status-picker-model.ts";
import { StatusPicker } from "./status-picker.tsx";

function status(
  id: string,
  name: string,
  description: string,
  category: TaskStatusRow["category"],
  position: number,
  color: TaskStatusRow["color"] = "label-gray",
): TaskStatusRow {
  return {
    id,
    name,
    nameKey: name.toLowerCase(),
    description,
    color,
    category,
    position,
    roles: [],
    mergedIntoId: null,
    deletedAt: null,
    createdBy: "mei",
    updatedBy: "mei",
    createdAt: 0,
    updatedAt: 0,
  };
}

const STATUSES = [
  status("backlog", "Backlog", "Worth doing some day. Nobody has planned it yet.", "backlog", 0),
  status("planned", "Planned", "Agreed to do, but not picked for this week.", "unstarted", 0),
  status(
    "next",
    "Next up",
    "Picked for this week. Start these first.",
    "unstarted",
    1,
    "label-teal",
  ),
  status(
    "progress",
    "In progress",
    "Someone or a Bot is working on it.",
    "started",
    0,
    "label-yellow",
  ),
  status("review", "In review", "A delivery waits for its reviewer.", "started", 1, "label-blue"),
  status(
    "changes",
    "Changes requested",
    "The reviewer asked for changes. The owner picks it up again.",
    "started",
    2,
    "label-red",
  ),
  status(
    "staging",
    "Staging",
    "Merged after review and on staging. Check it there before the release.",
    "started",
    3,
    "label-violet",
  ),
  status("accepted", "Accepted", "The work is done and accepted.", "completed", 0, "label-green"),
] as const;

afterEach(cleanup);

describe("StatusPicker", () => {
  it("lists statuses grouped by category, marks the current one, and filters names and descriptions", () => {
    const onSelect = vi.fn();
    render(
      <StatusPicker
        statuses={STATUSES}
        currentId="review"
        onSelect={onSelect}
        onManageStatuses={vi.fn()}
      />,
    );

    const dialog = screen.getByRole("dialog", { name: "Change status" });
    const input = within(dialog).getByRole("combobox", { name: "Change status…" });
    expect(input).toHaveFocus();
    expect(within(dialog).getByRole("group", { name: "Started" })).toBeVisible();
    expect(within(dialog).getByRole("option", { name: "In review, current" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(within(dialog).getByRole("img", { name: "Current" })).toBeVisible();
    expect(within(dialog).getByText("A delivery waits for its reviewer.")).toBeVisible();
    expect(within(dialog).getByRole("button", { name: /Manage statuses/ })).toBeVisible();

    fireEvent.change(input, { target: { value: "working" } });
    expect(within(dialog).queryByRole("option", { name: /In review/ })).toBeNull();
    const progress = within(dialog).getByRole("option", { name: /^In progress,/ });
    expect(progress).toHaveAttribute("aria-describedby", expect.any(String));
    expect(progress.querySelector(".status-picker-match")?.textContent).toContain("working on it");
    expect(within(dialog).getByText("Someone or a Bot is working on it.")).toBeVisible();

    fireEvent.click(within(dialog).getByRole("button", { name: "Clear search" }));
    expect(within(dialog).getByRole("option", { name: "In review, current" })).toBeVisible();

    fireEvent.change(input, { target: { value: "stag" } });
    expect(within(dialog).getByText(/Stag/)).toBeVisible();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ id: "staging" }));
  });

  it("navigates with arrows and ignores the Enter that finishes IME composition", () => {
    const onSelect = vi.fn();
    const onEscape = vi.fn();
    render(
      <StatusPicker
        statuses={STATUSES}
        currentId="review"
        initialHighlightId="staging"
        onSelect={onSelect}
        onEscape={onEscape}
      />,
    );
    const input = screen.getByRole("combobox", { name: "Change status…" });
    expect(screen.getByRole("option", { name: "Staging" })).toHaveAttribute("data-active", "true");

    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(screen.getByRole("option", { name: "Accepted" })).toHaveAttribute("data-active", "true");
    fireEvent.keyDown(input, { key: "ArrowUp" });
    expect(screen.getByRole("option", { name: "Staging" })).toHaveAttribute("data-active", "true");

    fireEvent.compositionStart(input);
    fireEvent.keyDown(input, { key: "Enter", keyCode: 229 });
    expect(onSelect).not.toHaveBeenCalled();
    fireEvent.compositionEnd(input);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ id: "staging" }));

    fireEvent.keyDown(input, { key: "Escape" });
    expect(onEscape).toHaveBeenCalledTimes(1);
  });

  it("supports multi-select filter categories with counts and faint marks", () => {
    const counts = new Map([
      ["backlog", 2],
      ["planned", 2],
      ["next", 2],
      ["progress", 2],
      ["review", 2],
      ["changes", 1],
      ["staging", 4],
      ["accepted", 12],
    ]);
    function Harness() {
      const [selected, setSelected] = useState<readonly string[]>([]);
      return (
        <StatusPicker
          mode="filter"
          statuses={STATUSES}
          selectedIds={selected}
          counts={counts}
          initialHighlightId="next"
          onSelectedIdsChange={setSelected}
        />
      );
    }
    render(<Harness />);
    const dialog = screen.getByRole("dialog", { name: "Filter by status" });
    const category = within(dialog).getByRole("option", {
      name: "Any Started status, 9 Tasks",
    });
    expect(category).toHaveAttribute("aria-checked", "false");
    expect(within(dialog).getByRole("option", { name: "Next up, 2 Tasks" })).toHaveAttribute(
      "data-active",
      "true",
    );

    fireEvent.click(category);
    expect(category).toHaveAttribute("aria-checked", "true");
    const started = within(dialog).getByRole("group", { name: "Started" });
    for (const row of within(started).getAllByRole("option")) {
      expect(row).toHaveAttribute("aria-checked", "true");
    }
    expect(
      within(started)
        .getByRole("option", { name: "In progress, 2 Tasks" })
        .querySelector(".status-picker-mark"),
    ).toHaveAttribute("data-faint", "true");

    fireEvent.click(within(dialog).getByRole("option", { name: "Next up, 2 Tasks" }));
    expect(within(dialog).getByRole("option", { name: "Next up, 2 Tasks" })).toHaveAttribute(
      "aria-checked",
      "true",
    );

    fireEvent.click(category);
    expect(category).toHaveAttribute("aria-checked", "false");
    expect(within(dialog).getByRole("option", { name: "Next up, 2 Tasks" })).toHaveAttribute(
      "aria-checked",
      "true",
    );

    const input = within(dialog).getByRole("combobox", { name: "Filter by status" });
    fireEvent.change(input, { target: { value: "changes" } });
    expect(
      within(dialog).getByRole("option", { name: "Changes requested, 1 Tasks" }),
    ).toBeVisible();
    expect(within(dialog).queryByRole("group", { name: "Backlog" })).toBeNull();
  });

  it("renders role limits and delete outcome copy", () => {
    const { rerender } = render(
      <StatusPicker
        mode="role"
        placeholder="New Tasks start in…"
        statuses={STATUSES}
        currentId="planned"
        keep={(entry) => entry.category === "backlog" || entry.category === "unstarted"}
        why="New Tasks can only start in a Backlog or Unstarted status."
      />,
    );
    const roleDialog = screen.getByRole("dialog", { name: "New Tasks start in" });
    expect(within(roleDialog).getByRole("option", { name: "Backlog" })).toBeVisible();
    expect(within(roleDialog).getByRole("option", { name: "Planned, current" })).toBeVisible();
    expect(within(roleDialog).getByRole("option", { name: "Next up" })).toBeVisible();
    expect(within(roleDialog).queryByRole("option", { name: "In progress" })).toBeNull();
    expect(
      within(roleDialog).getByText("New Tasks can only start in a Backlog or Unstarted status."),
    ).toBeVisible();

    rerender(
      <StatusPicker
        key="delete"
        mode="delete"
        placeholder="Move 4 Tasks to…"
        statuses={STATUSES}
        source={{ id: "staging", name: "Staging", taskCount: 4 }}
        initialHighlightId="review"
        keep={(entry) =>
          ["backlog", "unstarted", "started"].includes(entry.category) && entry.id !== "staging"
        }
      />,
    );
    const deleteDialog = screen.getByRole("dialog", { name: "Move Staging Tasks to" });
    expect(within(deleteDialog).queryByRole("option", { name: /Staging/ })).toBeNull();
    expect(within(deleteDialog).getByText("4 Tasks in Staging will show In review.")).toBeVisible();
    expect(
      within(deleteDialog).getByText("Staging is deleted, and Undo brings it back."),
    ).toBeVisible();

    rerender(
      <StatusPicker
        key="delete-role"
        mode="delete"
        placeholder="Move 2 Tasks to…"
        statuses={STATUSES}
        source={{ id: "review", name: "In review", taskCount: 2, roles: ["Review requests"] }}
        initialHighlightId="staging"
        keep={(entry) => entry.category === "started" && entry.id !== "review"}
        why="It holds Review requests, so it can only go to a Started status."
      />,
    );
    const roleDelete = screen.getByRole("dialog", { name: "Move In review Tasks to" });
    expect(within(roleDelete).getByText("2 Tasks in In review will show Staging.")).toBeVisible();
    expect(within(roleDelete).getByText("Review requests go there too.")).toBeVisible();
    expect(within(roleDelete).queryByRole("button", { name: /Manage statuses/ })).toBeNull();
  });

  it("excludes deleted and merged statuses and defaults count copy", () => {
    const model = buildStatusPickerModel({
      statuses: [
        ...STATUSES,
        { ...status("gone", "Gone", "", "started", 4), mergedIntoId: "staging" },
      ],
      mode: "menu",
      currentId: "review",
      selectedIds: undefined,
      counts: undefined,
      keep: undefined,
      allowedStatusIds: undefined,
      query: "",
    });
    const names = model.navigable.flatMap((option) =>
      option.kind === "status" ? [option.status.name] : [],
    );
    expect(names).not.toContain("Gone");
    expect(
      statusPickerCopy({
        mode: "delete",
        source: { id: "planned", name: "Planned", taskCount: 1 },
        sourceTaskCount: 1,
        activeStatus: STATUSES[0],
        outcome: undefined,
      }).outcomeText,
    ).toBe("1 Task in Planned will show Backlog. ");
  });
});
