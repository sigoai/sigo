import { Cloud, GitBranch, Plus } from "lucide-react";

import { StatusDot } from "../../ui/index.ts";
import type { ComputerSpace } from "./computer-spaces.ts";
import type { Computer, ComputerStatus } from "./computers.ts";
import { isDirectoryStale } from "./directory-freshness.ts";

// Sticky header of one Computer group in the sidebar Spaces section (MainCards board): cloud/connection
// status, Computer name, directory freshness, worktree entry, and the one-step New Space button.

/** Group header status dot: green for online, gray for offline, amber for waiting approval; refused also shows offline with a reason alongside. */
export const HEADER: Record<ComputerStatus, { dot: "done" | "idle" | "attention"; label: string }> =
  {
    online: { dot: "done", label: "Online" },
    offline: { dot: "idle", label: "Offline" },
    approval: { dot: "attention", label: "Waiting for approval on this computer" },
    refused: { dot: "idle", label: "Unable to access" },
  };

export function ComputerSpacesHeader({
  computer,
  status,
  cloudStatusLabel,
  cloudDotStatus,
  entrySpace,
  targetReachable,
  createPending,
  coresReady,
  onOpenWorktrees,
  onAddSpace,
}: {
  computer: Computer;
  status: ComputerStatus;
  cloudStatusLabel: string | undefined;
  cloudDotStatus: "done" | "active" | "idle";
  /** Space whose repository drives the worktree entry; absent disables it. */
  entrySpace: ComputerSpace | undefined;
  targetReachable: boolean;
  createPending: boolean;
  /** At least one core on this Computer can receive a new Space. */
  coresReady: boolean;
  onOpenWorktrees: () => void;
  onAddSpace: () => void;
}) {
  const { name, directory } = computer;
  const header = HEADER[status];
  const canCreate = computer.local || status === "online";
  return (
    <div className="sticky top-0 z-10 flex h-5.5 flex-none items-center gap-1.5 bg-surface-ground pr-1 pl-2 text-caption font-medium text-fg-subtle">
      {computer.isCloud ? (
        <>
          <Cloud aria-hidden="true" className="size-3 flex-none text-fg-muted" />
          <StatusDot
            status={cloudDotStatus}
            variant="dot"
            title={cloudStatusLabel ?? header.label}
          />
        </>
      ) : status === "offline" || status === "refused" ? (
        <span
          aria-hidden="true"
          data-slot="status-dot"
          data-tone="idle"
          title={header.label}
          className="size-1.5 flex-none rounded-capsule border border-fg-subtle"
        />
      ) : (
        <StatusDot status={header.dot} variant="dot" title={header.label} />
      )}
      <span className="sr-only">{cloudStatusLabel ?? header.label}</span>
      <span className="min-w-0 flex-1 truncate">{name}</span>
      {cloudStatusLabel && (
        <span data-slot="cloud-env-status" className="flex-none text-caption text-fg-subtle">
          {cloudStatusLabel}
        </span>
      )}
      {isDirectoryStale(directory) && (
        <span
          role="status"
          data-slot="directory-freshness"
          data-freshness={directory?.freshness}
          className="flex-none text-caption text-fg-muted"
        >
          Syncing
        </span>
      )}
      {canCreate && (
        <button
          type="button"
          aria-label="Open or create worktree"
          title={entrySpace?.repository ? undefined : "Current Space is not in a Git repository"}
          disabled={!entrySpace || !targetReachable}
          onClick={onOpenWorktrees}
          className="grid size-5 flex-none cursor-pointer place-items-center rounded-capsule border-0 bg-transparent text-fg-subtle hover:bg-fill-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none disabled:cursor-default disabled:opacity-40"
        >
          <GitBranch aria-hidden="true" className="size-3" />
        </button>
      )}
      {canCreate && (
        <button
          type="button"
          aria-label="New Space on this computer"
          disabled={!coresReady || createPending || !targetReachable}
          onClick={onAddSpace}
          className="grid size-5 flex-none cursor-pointer place-items-center rounded-capsule border-0 bg-transparent text-fg-subtle hover:bg-fill-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none disabled:cursor-default disabled:opacity-40"
        >
          <Plus aria-hidden="true" className="size-3" />
        </button>
      )}
    </div>
  );
}
