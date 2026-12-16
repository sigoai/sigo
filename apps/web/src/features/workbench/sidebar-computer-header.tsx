import { Cloud, GitBranch, Plus } from "lucide-react";

import { StatusDot } from "../../ui/index.ts";
import { offlineFor } from "../computers/offline-for.ts";
import type { ComputerSpace } from "./computer-spaces.ts";
import type { Computer, ComputerStatus } from "./computers.ts";
import { isDirectoryStale } from "./directory-freshness.ts";
import { useNow } from "./use-now.ts";

// Sticky header of one Computer group in the sidebar Spaces section (DeskShell board, decision 0149): Computer name,
// cloud or connection status, directory freshness, worktree entry, and the one-step New Space button. An online
// computer shows no dot; an offline or refused one says so in words on the same line.

/** Group header status: `dot` is only drawn while waiting for approval; offline and refused show their label as text. */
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
  const { name, directory, lastSeenAt } = computer;
  const header = HEADER[status];
  const canCreate = computer.local || status === "online";
  const offlineText = !computer.isCloud && (status === "offline" || status === "refused");
  const now = useNow(offlineText && Boolean(lastSeenAt));
  return (
    <div className="sticky top-0 z-10 flex h-6 flex-none items-center gap-1.5 bg-surface-ground pr-0.5 pl-2 text-caption font-medium text-fg-subtle">
      {computer.isCloud ? (
        <>
          <Cloud aria-hidden="true" className="size-3 flex-none text-fg-muted" />
          <StatusDot
            status={cloudDotStatus}
            variant="dot"
            title={cloudStatusLabel ?? header.label}
          />
        </>
      ) : (
        status === "approval" && (
          <StatusDot status={header.dot} variant="dot" title={header.label} />
        )
      )}
      {!offlineText && <span className="sr-only">{cloudStatusLabel ?? header.label}</span>}
      <span className="min-w-0 flex-1 truncate">{name}</span>
      {offlineText && (
        <span data-slot="computer-offline" className="flex-none font-normal">
          {status === "offline" && lastSeenAt ? offlineFor(lastSeenAt, now) : header.label}
        </span>
      )}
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
