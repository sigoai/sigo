import type { useNavigate } from "@tanstack/react-router";

import type { TaskViewLink } from "../tasks/index.ts";
import { findInViewLink, taskViewLink } from "./workspaces-links.ts";

type Navigate = ReturnType<typeof useNavigate>;

/** What `?taskView=`, `?taskLabel=`, `?taskStatus=` or `?find=` asks the shown Workspace's Task list for. */
export function workspaceTaskViewLink(
  workspaceId: string | undefined,
  requested: string,
  search: {
    readonly taskView?: string | undefined;
    readonly taskLabel?: string | undefined;
    readonly taskStatus?: string | undefined;
    readonly find?: string | undefined;
  },
  navigate: Navigate,
): TaskViewLink | undefined {
  if (!workspaceId) return undefined;
  const { taskView, taskLabel, taskStatus, find } = workspaceId === requested ? search : {};
  return {
    viewId: taskView,
    labelId: taskLabel,
    statusId: taskStatus,
    findText: find ?? "",
    keepFindText: (text) => void navigate(findInViewLink(text)),
    open: (viewId, findText) =>
      navigate({
        ...taskViewLink(workspaceId, viewId, findText),
        // An address without a View shows the last one, so going back to it would do nothing.
        replace: !taskView && !taskLabel && !taskStatus,
      }),
  };
}
