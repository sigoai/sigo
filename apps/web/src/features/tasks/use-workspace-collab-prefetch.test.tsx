import { formatTaskDescriptionRoomId } from "@sigo/collab/schema";
import { act, renderHook } from "@testing-library/react";
import { useState } from "react";
import { expect, it, vi } from "vitest";

import {
  addPendingNewTaskCollabId,
  clearPendingNewTaskCollabIds,
  readPendingNewTaskCollabIds,
} from "./task-draft-storage.ts";
import { createSeededSession, makeTask, WORKSPACE } from "./task-list-test-fixture.tsx";
import { useCollabPrefetchScope } from "./use-collab-scope.ts";
import { useWorkspaceCollabPrefetch } from "./use-workspace-collab-prefetch.ts";
import { syncOneCollabRoom } from "./workspace-tasks-sync-helpers.ts";

vi.mock("./workspace-tasks-sync-helpers.ts", async (original) => ({
  ...(await original<typeof import("./workspace-tasks-sync-helpers.ts")>()),
  syncOneCollabRoom: vi.fn(async () => true),
}));

it("keeps a pending upload while its editor is open and retries on close", async () => {
  const service = new URL("https://api.sigo.sh");
  const workspaceId = WORKSPACE.id;
  const task = makeTask({ id: "t-1", title: "Saved offline" });
  const roomId = formatTaskDescriptionRoomId(task.id);
  const { session } = await createSeededSession({ tasks: [task] });
  addPendingNewTaskCollabId(service.origin, workspaceId, task.id);
  vi.useFakeTimers();
  const view = renderHook(() => {
    const [collabSyncTrigger, setTrigger] = useState(0);
    const scope = useCollabPrefetchScope(workspaceId, () => setTrigger((n) => n + 1));
    useWorkspaceCollabPrefetch({
      ...scope,
      workspaceId,
      service,
      session,
      sessionOverride: undefined,
      isOffline: false,
      syncStatus: "synced",
      sessionSeq: 5,
      collabSyncTrigger,
      getAuthToken: async () => "token",
    });
    return scope;
  });
  try {
    act(() => view.result.current.setCollabRoomActive(roomId, true));
    await act(async () => vi.advanceTimersByTimeAsync(150));
    expect(syncOneCollabRoom).not.toHaveBeenCalled();
    expect(readPendingNewTaskCollabIds(service.origin, workspaceId)).toEqual([task.id]);

    act(() => view.result.current.setCollabRoomActive(roomId, false));
    await act(async () => vi.advanceTimersByTimeAsync(150));
    expect(syncOneCollabRoom).toHaveBeenCalledOnce();
    expect(readPendingNewTaskCollabIds(service.origin, workspaceId)).toEqual([]);
  } finally {
    view.unmount();
    session.close();
    clearPendingNewTaskCollabIds(service.origin, workspaceId);
    vi.useRealTimers();
  }
});
