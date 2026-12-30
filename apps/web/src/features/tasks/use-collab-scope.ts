import { collabScopeKey, subscribeCollabScopes } from "@sigo/collab/client";
import { formatTaskDescriptionRoomId } from "@sigo/collab/schema";
import { createStore } from "@sigo/state";
import { useStore } from "@sigo/state/react";
import { useEffect, useRef } from "react";

const scopes = createStore<{ version: number }>(() => ({ version: 0 }));
subscribeCollabScopes(() => scopes.setState(({ version }) => ({ version: version + 1 })));
export function useCollabScope(workspaceId: string): string {
  return useStore(scopes, () => collabScopeKey(workspaceId));
}

export function useCollabPrefetchScope(
  workspaceId: string | null,
  onPendingRoomClosed: () => void,
) {
  const collabScope = useCollabScope(workspaceId ?? "");
  const activeCollabRoomsRef = useRef(new Set<string>());
  const prefetchedCollabRoomsRef = useRef(new Set<string>());
  const pendingNewTaskCollabIdsRef = useRef(new Set<string>());
  function setCollabRoomActive(roomId: string, active: boolean): void {
    if (active) {
      activeCollabRoomsRef.current.add(roomId);
      prefetchedCollabRoomsRef.current.add(roomId);
    } else {
      if (!activeCollabRoomsRef.current.delete(roomId)) return;
      for (const taskId of pendingNewTaskCollabIdsRef.current) {
        if (formatTaskDescriptionRoomId(taskId) === roomId) {
          onPendingRoomClosed();
          break;
        }
      }
    }
  }

  useEffect(() => {
    prefetchedCollabRoomsRef.current.clear();
    activeCollabRoomsRef.current.clear();
    pendingNewTaskCollabIdsRef.current.clear();
  }, [workspaceId, collabScope]);
  return {
    collabScope,
    pendingNewTaskCollabIdsRef,
    activeCollabRoomsRef,
    prefetchedCollabRoomsRef,
    setCollabRoomActive,
  };
}
