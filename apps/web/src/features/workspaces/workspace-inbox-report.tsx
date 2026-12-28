import { useEffect } from "react";

import type { DesktopHost } from "../desktop-host/desktop-host.ts";
import { useAccountWorkspaceInbox } from "./workspace-inbox-items.tsx";

/**
 * Tells native what waits for the person in their Workspaces, so its counts change at once. It needs
 * the account, so it stands below the account service of the page.
 */
export function WorkspaceInboxReport({ desktopHost }: { readonly desktopHost: DesktopHost }) {
  const { items, mentions } = useAccountWorkspaceInbox();
  useEffect(() => {
    // Not read yet, which is not the same as nothing.
    if (!mentions) return;
    desktopHost.reportWorkspaceInbox({
      requests: items.map(({ id, workspace, createdAt }) => ({
        id,
        workspaceId: workspace.id,
        workspaceName: workspace.name,
        since: createdAt,
      })),
      mentions: mentions.map(({ workspace, taskKey, taskTitle, commentId, since }) => ({
        workspaceId: workspace.id,
        workspaceName: workspace.name,
        taskKey,
        taskTitle,
        commentId,
        since,
      })),
    });
  }, [desktopHost, items, mentions]);
  return null;
}
