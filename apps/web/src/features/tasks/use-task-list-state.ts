import type { TaskListFilters, TaskListScope, TaskStatusCategory } from "@sigo/tasks/contract";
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
  const [closedOverrides, setClosedOverrides] = useState<ReadonlyMap<TaskStatusCategory, boolean>>(
    () => new Map(),
  );
  const [layout, setLayout] = useState<TaskLayout>("list");
  const [lastLinkedLabelId, setLastLinkedLabelId] = useState(linkedLabelId);
  if (lastLinkedLabelId !== linkedLabelId) {
    setLastLinkedLabelId(linkedLabelId);
    if (linkedLabelId !== undefined) {
      setScope("all");
      setLayout("list");
      setFilters({});
      setClosedOverrides(new Map());
    }
  }
  const [lastLinkedStatusId, setLastLinkedStatusId] = useState(linkedStatusId);
  if (lastLinkedStatusId !== linkedStatusId) {
    setLastLinkedStatusId(linkedStatusId);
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
