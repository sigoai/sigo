import { act, useEffect } from "react";
import { createRoot } from "test-renderer";
import { expect, it, vi } from "vitest";

const alert = vi.hoisted(() => vi.fn());
const markRead = vi.hoisted(() => vi.fn());
vi.mock("../workspace-notifications.ts", () => ({ clearStaleWorkspacePresented: vi.fn() }));
vi.mock("react-native", () => ({ Alert: { alert } }));
vi.mock("./workspaces-api.ts", () => ({ mobileWorkspacesApi: () => ({}) }));
vi.mock("@sigo/workspaces/headless", () => {
  const mutation = () => ({ mutateAsync: vi.fn() });
  return {
    useAcceptInvitation: mutation,
    useAcceptWorkspaceTransfer: mutation,
    useApproveAccessRequest: mutation,
    useDeclineAccessRequest: mutation,
    useDeclineInvitation: mutation,
    useDeclineWorkspaceTransfer: mutation,
    useMarkNotificationRead: () => ({ mutate: markRead }),
    useWorkspaceInbox: () => ({ data: undefined, refetch: vi.fn() }),
    useWorkspaces: () => ({ data: undefined, isFetching: false }),
  };
});

import { useContainerInbox } from "./use-container-inbox.ts";

it("says why a notification comes back when it could not be marked read", () => {
  let latest: ReturnType<typeof useContainerInbox> | undefined;
  function Harness() {
    const inbox = useContainerInbox({
      service: new URL("https://api.sigo.sh"),
      active: true,
      now: 1,
      activeContainer: undefined,
      onJoined: undefined,
      onOpenJoin: undefined,
      onRemoved: undefined,
    });
    useEffect(() => void (latest = inbox));
    return null;
  }
  const root = createRoot();
  act(() => root.render(<Harness />));
  latest?.handlers.onMarkNotificationRead({ id: "notif-1" } as never);
  const [input, options] = markRead.mock.calls[0] ?? [];
  expect(input).toEqual({ notificationId: "notif-1" });
  options?.onError(new Error("Offline"));
  expect(alert).toHaveBeenCalledWith(
    "Could not mark this as read",
    "Check your connection and try again.",
  );
  act(() => root.unmount());
});
