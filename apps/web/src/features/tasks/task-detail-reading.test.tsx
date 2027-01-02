import { tasksCollectionDescriptor } from "@sigo/tasks/client";
import type { WorkspaceSyncSession } from "@sigo/workspaces/headless";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { keepTaskSourceList } from "./task-source-list.ts";
import {
  createSeededSession,
  makeTask,
  renderDetail,
  WORKSPACE,
} from "./testing/task-detail-fixture.tsx";

describe("Reading a Task", () => {
  const sessions: WorkspaceSyncSession[] = [];

  afterEach(() => {
    cleanup();
    for (const session of sessions) session.close();
    sessions.length = 0;
  });

  it("edits the title as text that wraps, without line breaks, and leaves IME input alone", async () => {
    const task = makeTask({ id: "t-41", title: "\u4fee\u590d Safari" });
    const session = await createSeededSession({ tasks: [task] });
    sessions.push(session);
    const user = userEvent.setup();
    renderDetail({ session, task, eventsOverride: [] });

    await user.click(screen.getByRole("button", { name: "\u4fee\u590d Safari" }));
    const field = screen.getByRole("textbox", { name: "Task title" });
    expect(field).toHaveFocus();
    // Return confirms the word that is being composed, and not the title.
    fireEvent.compositionStart(field);
    fireEvent.change(field, { target: { value: "\u4fee\u590d Safari \u652f\u4ed8" } });
    fireEvent.keyDown(field, { key: "Enter", isComposing: true, keyCode: 229 });
    expect(field).toBeVisible();
    fireEvent.compositionEnd(field);

    fireEvent.change(field, { target: { value: "first line\nsecond line" } });
    expect(field).toHaveValue("first line second line");
    await user.keyboard("{Escape}");
    expect(screen.getByRole("button", { name: "\u4fee\u590d Safari" })).toHaveFocus();
    expect(session.getCollection(tasksCollectionDescriptor).get("t-41")?.title).toBe(
      "\u4fee\u590d Safari",
    );
  });

  it("goes through the list it was opened from with J and K, and not while someone types", async () => {
    const tasks = ["t-1", "t-2", "t-3"].map((id, index) =>
      makeTask({ id, title: id, number: index + 1, identifier: `PAY-${String(index + 1)}` }),
    );
    const session = await createSeededSession({ tasks });
    sessions.push(session);
    const onStepToTask = vi.fn();
    const user = userEvent.setup();
    keepTaskSourceList(WORKSPACE.id, { visibleTaskIds: ["t-3", "t-2", "t-1"] });
    renderDetail({ session, task: tasks[1]!, eventsOverride: [], onStepToTask });

    expect(document.querySelector('[data-slot="task-place"]')).toHaveTextContent("Task 2 / of 3");
    fireEvent.keyDown(window, { key: "j" });
    expect(onStepToTask).toHaveBeenLastCalledWith("PAY-1");
    fireEvent.keyDown(window, { key: "j", repeat: true });
    expect(onStepToTask).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("button", { name: "Previous Task" }));
    expect(onStepToTask).toHaveBeenLastCalledWith("PAY-3");

    await user.click(screen.getByRole("button", { name: "t-2" }));
    await user.keyboard("jk");
    expect(screen.getByRole("textbox", { name: "Task title" })).toHaveValue("t-2jk");
    expect(onStepToTask).toHaveBeenCalledTimes(2);
  });

  it("has no place and no steps when it was not opened from a list", async () => {
    const task = makeTask({ id: "t-41", title: "Fix Safari pay click" });
    const session = await createSeededSession({ tasks: [task] });
    sessions.push(session);
    renderDetail({ session, task, eventsOverride: [] });
    expect(screen.queryByRole("button", { name: "Next Task" })).toBeNull();
    expect(screen.getByRole("button", { name: "Copy link" })).toBeVisible();
  });
});
