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
  return {
    closedOverrides,
    reset,
    set: (statusId: string, expanded: boolean) =>
      setClosedOverrides((current) => new Map(current).set(statusId, expanded)),
    toggle: (statusId: string, expandedByDefault: boolean) =>
      setClosedOverrides((current) =>
        new Map(current).set(statusId, !(current.get(statusId) ?? expandedByDefault)),
      ),
  };
}
