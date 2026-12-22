import type { TaskRow } from "@sigo/tasks/contract";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createSeededSession, makeTask, renderList } from "./task-list-test-fixture.tsx";

afterEach(cleanup);

/** A cached row without the field ADR-0089 made required. */
function unreadableTask(): TaskRow {
  const { manualOrderKey: _missing, ...row } = makeTask({ id: "t-1", title: "Refund export" });
  return row as TaskRow;
}

describe("Workspace sync problems", () => {
  it("explains that sync stopped instead of saying there are no Tasks", async () => {
    const { session } = await createSeededSession({ tasks: [unreadableTask()] });
    const reconnect = vi.spyOn(session, "reconnect");
    renderList({ session });

    expect(session.getStatus()).toBe("error");
    expect(screen.getByRole("heading", { name: "Could not sync Payments" })).toBeVisible();
    expect(screen.queryByText(/No Tasks/)).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent("Sync stopped");

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(reconnect).toHaveBeenCalledOnce();
    session.close();
  });

  it("keeps readable Tasks on screen while sync is stopped", async () => {
    const { session } = await createSeededSession({
      tasks: [unreadableTask(), makeTask({ id: "t-2", number: 2, title: "Weekly payout" })],
    });
    renderList({ session, initialPendingCount: 2 });

    expect(screen.queryByRole("heading", { name: "Could not sync Payments" })).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent("Sync stopped \u00B7 2 changes pending");
    session.close();
  });
});
