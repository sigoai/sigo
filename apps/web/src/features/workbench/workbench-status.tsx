import type { TerminalDirectory } from "@sigo/terminals/contract";
import { Eye } from "lucide-react";

import { devInstance } from "../environment/dev-instance.ts";
import { isDirectoryStale } from "./directory-freshness.ts";
import { viewersLabel } from "./viewer-presence.ts";

// Decision 0063: on-demand conditional indicators placed at the right end of the top tab bar (no permanent bottom status bar).

const EMPTY_VIEWERS: readonly string[] = [];

/**
 * Trailing conditional status indicators for the top tab bar:
 * - Observer presence ("iPhone is observing") when another device is viewing a terminal in the active tab.
 * - "Directory syncing" when the main-area computer's directory is stale/syncing (covers collapsed sidebar too).
 * - Local dev worktree badge (`Dev · <name>`) during `pnpm dev` (absent in production).
 * Renders nothing when none of these indicators are active.
 */
export function WorkbenchTabStatus({
  directory,
  viewers = EMPTY_VIEWERS,
}: {
  /** Directory of the main-area computer; undefined when unreadable. */
  directory: TerminalDirectory | undefined;
  /** Other devices observing terminals in the active tab. */
  viewers?: readonly string[];
}) {
  const viewerText = viewersLabel(viewers);
  const stale = isDirectoryStale(directory);
  if (!viewerText && !stale && !devInstance) return null;

  return (
    <div
      data-slot="workbench-tab-status"
      className="flex min-w-0 flex-none items-center gap-3 pr-1 text-caption whitespace-nowrap text-fg-subtle"
    >
      {viewerText && (
        <span
          data-slot="viewer-presence"
          title={viewers.join(", ")}
          className="flex min-w-0 flex-none items-center gap-1.25 text-fg-subtle"
        >
          <Eye aria-hidden="true" className="size-3 flex-none" />
          <span className="truncate">{viewerText}</span>
        </span>
      )}
      {stale && (
        <span
          role="status"
          data-slot="status-directory-freshness"
          data-freshness={directory?.freshness}
          className="flex-none text-fg-muted"
        >
          Directory syncing
        </span>
      )}
      {devInstance && (
        <span
          data-slot="status-dev-instance"
          title={devInstance.branch}
          className="min-w-0 truncate text-fg-muted"
        >
          Dev · {devInstance.name}
        </span>
      )}
    </div>
  );
}
