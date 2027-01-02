import type { TaskCategoryGroup } from "@sigo/tasks/contract";
import { useState } from "react";

/** The groups of finished Tasks that were opened or folded by hand. What was done in one View stays in it. */
export function useTaskListFolds(viewId: string) {
  const [closedOverrides, setClosedOverrides] = useState<ReadonlyMap<string, boolean>>(
    () => new Map(),
  );
  const reset = () => setClosedOverrides(new Map());
  const [foldsOf, setFoldsOf] = useState(viewId);
  if (foldsOf !== viewId) {
    setFoldsOf(viewId);
    reset();
  }
  const set = (statusId: string, expanded: boolean) =>
    setClosedOverrides((current) => new Map(current).set(statusId, expanded));
  return {
    closedOverrides,
    reset,
    set,
    /** Opens the group of finished Tasks that has this one. */
    openGroupOf(groups: readonly TaskCategoryGroup[], taskId: string) {
      const group = groups.find(({ tasks }) => tasks.some(({ id }) => id === taskId));
      if (group?.isClosed) set(group.statusId, true);
    },
    toggle: (statusId: string, expandedByDefault: boolean) =>
      setClosedOverrides((current) =>
        new Map(current).set(statusId, !(current.get(statusId) ?? expandedByDefault)),
      ),
  };
}
