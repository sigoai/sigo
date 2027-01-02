import type { useNavigate } from "@tanstack/react-router";

import type { TaskViewLink } from "../tasks/index.ts";
import type { ListPosition } from "../tasks/task-list-history.ts";
import { pageLink, taskViewLink } from "./workspaces-links.ts";

type Navigate = ReturnType<typeof useNavigate>;

/** What `?view=`, `?label=`, `?status=` or `?find=` asks the shown Workspace's Task list for. */
export function workspaceTaskViewLink(
  address: string | undefined,
  search: {
    readonly taskView?: string | undefined;
    readonly taskLabel?: string | undefined;
    readonly taskStatus?: string | undefined;
    readonly find?: string | undefined;
  },
  navigate: Navigate,
  position: ListPosition | undefined,
  remember: TaskViewLink["remember"],
): TaskViewLink | undefined {
  if (!address) return undefined;
  const { taskView, taskLabel, taskStatus, find } = search;
  return {
    position,
    remember,
    viewId: taskView,
    labelId: taskLabel,
    statusId: taskStatus,
    findText: find ?? "",
    // Each letter replaces the last one, so Back leaves the list at once.
    keepFindText: (text) =>
      void navigate({
        ...pageLink({
          kind: "tasks",
          address,
          // The kept position of the list goes, and with it the View that it names.
          view: taskView ?? (taskLabel || taskStatus ? undefined : position?.view),
          label: taskLabel,
          status: taskStatus,
          find: text,
        }),
        replace: true,
      }),
    open: (viewId, findText) =>
      navigate({
        ...taskViewLink(address, viewId, findText),
        // An address without a View shows the last one, so going back to it would do nothing.
        replace: !taskView && !taskLabel && !taskStatus,
      }),
  };
}
