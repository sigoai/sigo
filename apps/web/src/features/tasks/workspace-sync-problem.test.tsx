import type { DesktopBridgeUpdate } from "@sigo/desktop-bridge";
import type { TaskRow } from "@sigo/tasks/contract";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { reloadPage } from "../account/page-location.ts";
import type { DesktopHost } from "../desktop-host/desktop-host.ts";
import { createSeededSession, makeTask, renderList } from "./task-list-test-fixture.tsx";

vi.mock("../account/page-location.ts", async (original) => ({
  ...(await original<typeof import("../account/page-location.ts")>()),
  reloadPage: vi.fn(),
}));

afterEach(() => {
  cleanup();
  vi.mocked(reloadPage).mockClear();
});

/** A Service that no longer accepts the contract of this client. */
async function refusingWebSocket() {
  const socket = Object.assign(new EventTarget(), {
    readyState: 1 as const,
    send: () => undefined,
    close: () => undefined,
  });
  setTimeout(() => socket.dispatchEvent(new CloseEvent("close", { code: 4426 })), 0);
  return socket;
}

/** Desktop around the page, with an updater that the test moves on. */
function fakeDesktop() {
  let update: DesktopBridgeUpdate = { phase: "idle" };
  const listeners = new Set<() => void>();
  const requestUpdate = vi.fn();
  const reportUnsyncedChanges = vi.fn();
  const host: Partial<DesktopHost> = {
    update: {
      get: () => update,
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      request: requestUpdate,
      reportUnsynced: reportUnsyncedChanges,
      repeatUnsynced: vi.fn(),
      dispose: vi.fn(),
    },
  };
  return {
    host: host as DesktopHost,
    requestUpdate,
    reportUnsyncedChanges,
    moveTo(next: DesktopBridgeUpdate) {
      update = next;
      act(() => {
        for (const listener of listeners) listener();
      });
    },
  };
}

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

  it("asks for an update instead of saying there are no Tasks, and refuses edits", async () => {
    const { session } = await createSeededSession({
      tasks: [],
      connectWebSocket: refusingWebSocket,
    });
    renderList({ session });

    expect(
      await screen.findByRole("heading", { name: "Update Sigo to open Payments" }),
    ).toBeVisible();
    expect(session.getStatus()).toBe("upgrade-required");
    expect(screen.queryByText(/No Tasks/)).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent("Update required");
    expect(screen.queryByRole("button", { name: /New Task/ })).toBeNull();
    session.close();
  });

  it("reloads the page in a browser, with and without Tasks on this device", async () => {
    for (const tasks of [[], [makeTask({ id: "t-1", title: "Weekly payout" })]]) {
      const { session } = await createSeededSession({ tasks, connectWebSocket: refusingWebSocket });
      const view = renderList({ session, initialPendingCount: 1 });
      const buttons = await screen.findAllByRole("button", { name: "Reload" });
      // One in the bar, and one in the place of the list when it is empty.
      expect(buttons).toHaveLength(tasks.length === 0 ? 2 : 1);
      expect(screen.getByRole("status")).toHaveTextContent(
        "Update required \u00B7 1 change pending",
      );
      for (const button of buttons) fireEvent.click(button);
      expect(reloadPage).toHaveBeenCalledTimes(buttons.length);
      vi.mocked(reloadPage).mockClear();
      view.unmount();
      session.close();
    }
  });

  it("runs the updater of Desktop and says how far it is", async () => {
    const desktop = fakeDesktop();
    const { session } = await createSeededSession({
      tasks: [makeTask({ id: "t-1", title: "Weekly payout" })],
      connectWebSocket: refusingWebSocket,
    });
    renderList({ session, desktopHost: desktop.host });

    fireEvent.click(await screen.findByRole("button", { name: "Update" }));
    expect(desktop.requestUpdate).toHaveBeenCalledOnce();
    desktop.moveTo({ phase: "downloading", version: "0.2.0", percent: 45 });
    expect(screen.getByRole("status")).toHaveTextContent("Downloading Sigo 0.2.0, 45%");
    expect(screen.queryByRole("button", { name: "Update" })).toBeNull();
    desktop.moveTo({ phase: "ready", version: "0.2.0" });
    fireEvent.click(screen.getByRole("button", { name: "Restart" }));
    expect(desktop.requestUpdate).toHaveBeenCalledTimes(2);
    expect(reloadPage).not.toHaveBeenCalled();
    session.close();
  });

  it("tells Desktop that these changes can no longer sync", async () => {
    const desktop = fakeDesktop();
    const { session } = await createSeededSession({
      tasks: [],
      connectWebSocket: refusingWebSocket,
    });
    renderList({ session, desktopHost: desktop.host, initialPendingCount: 3 });
    await screen.findByRole("heading", { name: "Update Sigo to open Payments" });
    expect(desktop.reportUnsyncedChanges).toHaveBeenLastCalledWith(expect.any(String), {
      changes: 3,
      syncStopped: true,
    });
    session.close();
  });

  it("asks for no update while the server is the older side", async () => {
    const { session } = await createSeededSession({ tasks: [] });
    vi.spyOn(session, "getStatus").mockReturnValue("service-behind");
    renderList({ session });
    expect(
      await screen.findByRole("heading", { name: "Your server is being updated" }),
    ).toBeVisible();
    expect(screen.getByRole("status")).toHaveTextContent("Your server is being updated");
    expect(screen.queryByRole("button", { name: /Update|Reload/ })).toBeNull();
    session.close();
  });

  it("still takes changes while the server is the older side", async () => {
    const { session } = await createSeededSession({
      tasks: [makeTask({ id: "t-1", title: "Weekly payout" })],
    });
    vi.spyOn(session, "getStatus").mockReturnValue("service-behind");
    renderList({ session, initialPendingCount: 1 });
    expect(screen.getByRole("status")).toHaveTextContent(
      "Your server is being updated \u00B7 1 change pending",
    );
    expect(screen.getByRole("button", { name: /New Task/ })).toBeVisible();
    session.close();
  });
});
