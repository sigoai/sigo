import type { SplitSidebarSection } from "../../../ui/index.ts";
import { useNow } from "../../../ui/lib/clock.tsx";
import {
  useAccountWorkspaceInbox,
  WorkspaceInboxDoneRows,
  WorkspaceInboxNeedsYouRows,
} from "../../workspaces/workspace-inbox-items.tsx";

/** The lower list of the sidebar. It holds what Workspaces ask; agents and Bots join it with SIGO-1281. */
export function useInboxSection(): SplitSidebarSection {
  const { api, items, notifications } = useAccountWorkspaceInbox(true);
  const hasItems = items.length > 0 || notifications.length > 0;
  const now = useNow(hasItems);
  return {
    slot: "sidebar-inbox",
    title: "Inbox",
    adornment:
      items.length > 0 ? (
        <span className="grid h-4.5 min-w-4.5 flex-none place-items-center rounded-capsule bg-status-attention px-1.25 text-caption font-semibold text-fg-on-accent">
          {items.length}
        </span>
      ) : undefined,
    content:
      api && hasItems ? (
        <div className="flex flex-col gap-2">
          {items.length > 0 && (
            <div className="flex flex-col gap-1">
              <span className="px-2 text-caption font-medium text-fg-subtle">Needs you</span>
              <WorkspaceInboxNeedsYouRows api={api} items={items} now={now} />
            </div>
          )}
          {notifications.length > 0 && (
            <div className="flex flex-col gap-1">
              <span className="px-2 text-caption font-medium text-fg-subtle">Done</span>
              <WorkspaceInboxDoneRows api={api} notifications={notifications} now={now} />
            </div>
          )}
        </div>
      ) : (
        <p className="m-0 px-2 py-1 text-caption text-fg-subtle">All caught up</p>
      ),
  };
}
