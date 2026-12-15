import { useEffect, useEffectEvent } from "react";

import type { TaskToastNotice } from "./workspace-tasks-sync-helpers.ts";

/** Follow a recovered create if the parent that lost it is still the open Task. */
export function useOpenRecoveredTask(
  selectedIdentifier: string | undefined,
  recoveredTask: TaskToastNotice["recoveredTask"],
  onOpenTask: (identifier: string) => void,
): void {
  const openIfParentSelected = useEffectEvent(
    (task: NonNullable<TaskToastNotice["recoveredTask"]>) => {
      if (selectedIdentifier === task.parentIdentifier) onOpenTask(task.identifier);
    },
  );
  useEffect(() => {
    if (recoveredTask) openIfParentSelected(recoveredTask);
  }, [recoveredTask]);
}
