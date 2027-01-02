import type { useNavigate } from "@tanstack/react-router";

import type { TaskViewLink } from "../tasks/index.ts";
import type { ListPosition } from "../tasks/task-list-history.ts";
import { taskViewLink } from "./workspaces-links.ts";

type Navigate = ReturnType<typeof useNavigate>;

/** What `?view=`, `?label=` or `?status=` asks the shown Workspace's Task list for. */
export function workspaceTaskViewLink(
  address: string | undefined,
  search: {
    readonly taskView?: string | undefined;
    readonly taskLabel?: string | undefined;
    readonly taskStatus?: string | undefined;
  },
  navigate: Navigate,
  position: ListPosition | undefined,
  remember: (view: string) => void,
): TaskViewLink | undefined {
  if (!address) return undefined;
  const { taskView, taskLabel, taskStatus } = search;
  return {
    position,
    remember,
    viewId: taskView,
    labelId: taskLabel,
    statusId: taskStatus,
    open: (viewId) =>
      navigate({
        ...taskViewLink(address, viewId),
        // An address without a View shows the last one, so going back to it would do nothing.
        replace: !taskView && !taskLabel && !taskStatus,
      }),
  };
}
