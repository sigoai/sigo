import { ChevronDown, Cloud, GitBranch, LaptopMinimal, Plus } from "lucide-react";

import { cn, ContextMenu, ContextMenuTrigger, StatusDot } from "../../ui/index.ts";
import { offlineFor } from "../computers/offline-for.ts";
import type { ComputerSpace } from "./computer-spaces.ts";
import type { Computer, ComputerStatus } from "./computers.ts";
import { isDirectoryStale } from "./directory-freshness.ts";
import {
  ComputerRowMenu,
  computerStatusNote,
  type ComputerRowFilter,
} from "./sidebar-computer-menu.tsx";
import { useNow } from "./use-now.ts";

// Sticky parent row of one Computer group in the sidebar Spaces section (DeskShell board, decisions 0149 / 0157): a 30px
// disclosure row with the computer glyph, name, cloud or connection status, directory freshness and a chevron that
// collapses the group; the worktree entry and the one-step New Space button show on hover and keyboard focus only. An
// online computer shows no dot; an offline or refused one says so in words before the chevron. Right-click (or Shift+F10
// on the focused row) opens the computer's own menu (decision 0160).

/** Group header status: `dot` is only drawn while waiting for approval; offline and refused show their label as text. */
export const HEADER: Record<ComputerStatus, { dot: "done" | "idle" | "attention"; label: string }> =
  {
    online: { dot: "done", label: "Online" },
    offline: { dot: "idle", label: "Offline" },
    approval: { dot: "attention", label: "Waiting for approval on this computer" },
    refused: { dot: "idle", label: "Unable to access" },
  };

const ACTION =
  "grid size-5 flex-none cursor-pointer place-items-center rounded-capsule border-0 bg-transparent text-fg-subtle hover:bg-fill-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none disabled:cursor-default disabled:opacity-40";

export function ComputerSpacesHeader({
  computer,
  status,
  cloudStatusLabel,
  cloudDotStatus,
  entrySpace,
  targetReachable,
  createPending,
  coresReady,
  open,
  filter,
  onToggle,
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
  /** This computer's Spaces are listed; the chevron collapses them. */
  open: boolean;
  /** The sidebar's Spaces filter; absent while it doesn't apply (signed out). */
  filter?: ComputerRowFilter | undefined;
  onToggle: () => void;
  onOpenWorktrees: () => void;
  onAddSpace: () => void;
}) {
  const { name, directory, lastSeenAt } = computer;
  const header = HEADER[status];
  const canCreate = computer.local || status === "online";
  const offlineText = !computer.isCloud && (status === "offline" || status === "refused");
  const now = useNow(offlineText && Boolean(lastSeenAt));
  const Glyph = computer.isCloud ? Cloud : LaptopMinimal;
  const newSpaceNote =
    computerStatusNote(status) ??
    (!coresReady || !targetReachable ? "No core" : createPending ? "Creating…" : undefined);
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div
          data-slot="computer-row"
          className="group/computer sticky top-0 z-10 flex h-7.5 flex-none items-center bg-surface-ground pr-2"
        >
          <button
            type="button"
            aria-expanded={open}
            title={name}
            onClick={onToggle}
            // The row keeps the hover fill while its menu is open (decision 0160).
            className="flex h-full min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-row border-0 bg-transparent pl-2 text-left text-body font-medium text-fg outline-none group-data-[state=open]/computer:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus"
          >
            <span
              aria-hidden="true"
              className="grid w-4.5 flex-none place-items-center text-fg-muted"
            >
              <Glyph className="size-3.75" />
            </span>
            <span className="min-w-0 flex-1 truncate">{name}</span>
            {computer.isCloud ? (
              <StatusDot
                status={cloudDotStatus}
                variant="dot"
                title={cloudStatusLabel ?? header.label}
              />
            ) : (
              status === "approval" && (
                <StatusDot status={header.dot} variant="dot" title={header.label} />
              )
            )}
            {!offlineText && <span className="sr-only">{cloudStatusLabel ?? header.label}</span>}
            {offlineText && (
              <span
                data-slot="computer-offline"
                className="flex-none text-caption font-normal text-fg-subtle"
              >
                {status === "offline" && lastSeenAt ? offlineFor(lastSeenAt, now) : header.label}
              </span>
            )}
            {cloudStatusLabel && (
              <span
                data-slot="cloud-env-status"
                className="flex-none text-caption font-normal text-fg-subtle"
              >
                {cloudStatusLabel}
              </span>
            )}
            {isDirectoryStale(directory) && (
              <span
                role="status"
                data-slot="directory-freshness"
                data-freshness={directory?.freshness}
                className="flex-none text-caption font-normal text-fg-muted"
              >
                Syncing
              </span>
            )}
            <ChevronDown
              aria-hidden="true"
              className={cn("size-2.5 flex-none text-fg-subtle", !open && "-rotate-90")}
            />
          </button>
          {canCreate && (
            // Transparent at rest so the names keep their width; hover and keyboard focus show them over the end of the row,
            // just left of the chevron, which never moves (a click aimed at the chevron must not land on New Space). A touch
            // screen keeps them in the row (decision 0157).
            <span
              data-slot="computer-actions"
              className="absolute inset-y-0 right-5.5 flex flex-none items-center gap-0.5 bg-surface-ground pl-1 opacity-0 group-focus-within/computer:opacity-100 group-hover/computer:opacity-100 pointer-coarse:static pointer-coarse:bg-transparent pointer-coarse:opacity-100"
            >
              <button
                type="button"
                aria-label="Open or create worktree"
                title={
                  entrySpace?.repository ? undefined : "Current Space is not in a Git repository"
                }
                disabled={!entrySpace || !targetReachable}
                onClick={onOpenWorktrees}
                className={ACTION}
              >
                <GitBranch aria-hidden="true" className="size-3" />
              </button>
              <button
                type="button"
                aria-label="New Space on this computer"
                disabled={!coresReady || createPending || !targetReachable}
                onClick={onAddSpace}
                className={ACTION}
              >
                <Plus aria-hidden="true" className="size-3" />
              </button>
            </span>
          )}
        </div>
      </ContextMenuTrigger>
      <ComputerRowMenu
        computer={computer}
        open={open}
        newSpaceNote={newSpaceNote}
        filter={filter}
        onAddSpace={onAddSpace}
        onToggle={onToggle}
      />
    </ContextMenu>
  );
}
