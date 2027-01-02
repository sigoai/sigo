import type { WorkspaceSyncSession } from "@sigo/workspaces/headless";
import { cleanup, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";

import { createSeededSession, makeTask, renderList } from "./task-list-test-fixture.tsx";

describe("Sub-task filter", () => {
  const sessions: WorkspaceSyncSession[] = [];

  afterEach(() => {
    cleanup();
    for (const session of sessions) session.close();
    sessions.length = 0;
  });

  it("shows only Tasks with sub-tasks from one row of the Filter menu", async () => {
    const { session } = await createSeededSession({
      tasks: [
        makeTask({ id: "parent", title: "Parent Task" }),
        makeTask({ id: "child", title: "Child Task", parentTaskId: "parent" }),
        makeTask({ id: "alone", title: "Task on its own" }),
      ],
    });
    sessions.push(session);
    renderList({ session });
    const user = userEvent.setup();
    const toggle = async () => {
      await user.click(screen.getByRole("button", { name: "Filter" }));
      return screen.findByRole("menuitemcheckbox", { name: "Has sub-tasks" });
    };

    expect(await toggle()).toHaveAttribute("aria-checked", "false");
    await user.click(await screen.findByRole("menuitemcheckbox", { name: "Has sub-tasks" }));
    expect(screen.getByRole("link", { name: /Parent Task/ })).toBeVisible();
    expect(screen.queryByRole("link", { name: /Child Task/ })).toBeNull();
    expect(screen.queryByRole("link", { name: /Task on its own/ })).toBeNull();
    expect(await toggle()).toHaveAttribute("aria-checked", "true");
    await user.keyboard("{Escape}");

    await user.click(screen.getByRole("button", { name: "Clear the Has sub-tasks filter" }));
    expect(screen.getByRole("link", { name: /Task on its own/ })).toBeVisible();
    expect(screen.queryByRole("toolbar", { name: "Filters" })).toBeNull();
  });
});
