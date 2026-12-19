import type { useNavigate } from "@tanstack/react-router";

import { clearStatusTasksLink, clearWorkspaceLabelTasksLink } from "./workspaces-links.ts";

type Navigate = ReturnType<typeof useNavigate>;

/** Task list link props for the Workspace shown through `?taskLabel=` or `?taskStatus=`. */
export function taskCardLinks(
  workspaceId: string | undefined,
  requested: string,
  taskLabel: string | undefined,
  taskStatus: string | undefined,
  navigate: Navigate,
) {
  const matches = workspaceId === requested;
  return {
    linkedLabelId: matches ? taskLabel : undefined,
    linkedStatusId: matches ? taskStatus : undefined,
    onClearLinkedLabel: taskLabel ? () => void navigate(clearWorkspaceLabelTasksLink()) : undefined,
    onClearLinkedStatus: taskStatus ? () => void navigate(clearStatusTasksLink()) : undefined,
  };
}
