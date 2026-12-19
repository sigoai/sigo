import type { TaskListFilters, TaskListScope } from "@sigo/tasks/contract";
import { useState } from "react";

import type { TaskLayout } from "./task-list-toolbar.tsx";

/** Local Task list view/filter state, resetting to linked label or status filters opened from settings. */
export function useTaskListState({
  linkedLabelId,
  linkedStatusId,
  initialScope,
  canMutate,
}: {
  readonly linkedLabelId: string | undefined;
  readonly linkedStatusId: string | undefined;
  readonly initialScope: TaskListScope | undefined;
  readonly canMutate: boolean;
}) {
  const [scope, setScope] = useState<TaskListScope>(canMutate ? (initialScope ?? "all") : "all");
  const [filters, setFilters] = useState<TaskListFilters>(() =>
    linkedStatusId ? { statusIds: [linkedStatusId] } : {},
  );
  const [closedOverrides, setClosedOverrides] = useState<ReadonlyMap<string, boolean>>(
    () => new Map(),
  );
  const [layout, setLayout] = useState<TaskLayout>("list");
  const [lastLinked, setLastLinked] = useState({
    labelId: linkedLabelId,
    statusId: linkedStatusId,
  });
  if (lastLinked.labelId !== linkedLabelId || lastLinked.statusId !== linkedStatusId) {
    setLastLinked({ labelId: linkedLabelId, statusId: linkedStatusId });
    if (linkedLabelId !== undefined) {
      setScope("all");
      setLayout("list");
      setFilters({});
      setClosedOverrides(new Map());
    }
    if (linkedStatusId !== undefined) {
      setScope("all");
      setLayout("list");
      setFilters({ statusIds: [linkedStatusId] });
      setClosedOverrides(new Map());
    }
  }
  return {
    scope,
    setScope,
    filters,
    setFilters,
    closedOverrides,
    setClosedOverrides,
    layout,
    setLayout,
  };
}
