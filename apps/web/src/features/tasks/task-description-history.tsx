import {
  formatTaskDescriptionRoomId,
  type CollabRevisionDetail,
  type CollabRevisionSummary,
} from "@sigo/collab/schema";
import type { WorkspaceMember } from "@sigo/workspaces/contract";
import { X } from "lucide-react";

import { cn } from "../../ui/index.ts";
import { formatTaskDetailDate } from "./task-detail-helpers.ts";

// Description history side panel matching DeskTaskDetail (`history` state; Decision 0124, ADR-0060, SIGO-655).
// Swaps in for the right-hand Properties column when opened from More actions -> Show description history.

export interface FormattedRevisionAuthors {
  readonly label: string;
  readonly firstLetter: string;
  readonly hasFormerMember: boolean;
}

/** Formats revision editor account IDs against the active Workspace roster, preserving departed editors' names. */
export function formatRevisionAuthors(
  editors: CollabRevisionSummary["editors"],
  members: readonly WorkspaceMember[],
  currentAccountId: string | null,
): FormattedRevisionAuthors {
  if (editors.length === 0) {
    return { label: "System", firstLetter: "S", hasFormerMember: false };
  }

  const memberById = new Map<string, WorkspaceMember>();
  for (const member of members) {
    memberById.set(member.accountId, member);
  }
  const hasRoster = members.length > 0;

  let hasFormerMember = false;
  let firstDisplayName: string | undefined;
  const names: string[] = [];
  for (const { accountId, name } of editors) {
    const member = memberById.get(accountId);
    if (member) {
      if (firstDisplayName === undefined) firstDisplayName = member.name;
      names.push(member.you || accountId === currentAccountId ? "You" : member.name);
    } else {
      if (hasRoster) hasFormerMember = true;
      const savedName = name.trim();
      if (savedName) {
        if (firstDisplayName === undefined) firstDisplayName = savedName;
        names.push(`${savedName} \u00B7 Former member`);
      } else {
        names.push("Former member");
      }
    }
  }

  const uniqueNames = [...new Set(names)];
  const label = uniqueNames.join(", ");
  const firstLetter =
    (firstDisplayName ?? uniqueNames[0] ?? "?").trim().slice(0, 1).toLocaleUpperCase() || "?";

  return { label, firstLetter, hasFormerMember };
}

export function formatRevisionTimestamp(createdAt: number, now: number): string {
  const date = new Date(createdAt);
  const current = new Date(now);
  const sameDay =
    date.getFullYear() === current.getFullYear() &&
    date.getMonth() === current.getMonth() &&
    date.getDate() === current.getDate();
  if (sameDay) {
    const hh = String(date.getHours()).padStart(2, "0");
    const mm = String(date.getMinutes()).padStart(2, "0");
    return `Today, ${hh}:${mm}`;
  }
  const yesterday = new Date(current.getTime() - 86_400_000);
  if (
    date.getFullYear() === yesterday.getFullYear() &&
    date.getMonth() === yesterday.getMonth() &&
    date.getDate() === yesterday.getDate()
  ) {
    return "Yesterday";
  }
  return formatTaskDetailDate(createdAt);
}

export interface TaskDescriptionHistoryPanelProps {
  readonly taskId: string;
  readonly revisions: readonly CollabRevisionSummary[];
  readonly loading: boolean;
  readonly error: string | null;
  readonly selectedRevisionId: string | null;
  readonly members: readonly WorkspaceMember[];
  readonly currentAccountId: string | null;
  readonly now: number;
  /** Stacked full-width layout for narrow viewports (instead of the wide right-hand column). */
  readonly stacked?: boolean | undefined;
  readonly onSelectRevision: (revision: CollabRevisionSummary) => void;
  readonly onClose: () => void;
  readonly onLoadMore?: (() => void) | undefined;
  readonly onRetry?: (() => void) | undefined;
}

export function TaskDescriptionHistoryPanel({
  taskId,
  revisions,
  loading,
  error,
  selectedRevisionId,
  members,
  currentAccountId,
  now,
  stacked = false,
  onSelectRevision,
  onClose,
  onLoadMore,
  onRetry,
}: TaskDescriptionHistoryPanelProps) {
  const roomId = formatTaskDescriptionRoomId(taskId);
  const latestRevisionId = revisions[0]?.id ?? null;

  return (
    <aside
      aria-label="Description history"
      data-slot="task-description-history"
      data-room-id={roomId}
      data-layout={stacked ? "stacked" : "side"}
      className={
        stacked
          ? "flex max-h-64 w-full flex-none flex-col border-b border-line-hair bg-surface-card"
          : "flex w-74 flex-none flex-col border-l border-line-hair bg-surface-card"
      }
    >
      <div className="flex h-11 flex-none items-center gap-2 pr-2 pl-4">
        <h2 className="m-0 flex-1 text-body-lg leading-5 font-semibold text-fg">
          Description history
        </h2>
        <button
          type="button"
          aria-label="Close description history"
          onClick={onClose}
          className="grid size-7 flex-none cursor-pointer place-items-center rounded-capsule border-0 bg-transparent text-fg-muted outline-none hover:bg-fill-regular hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus"
        >
          <X aria-hidden="true" className="size-3.5" />
        </button>
      </div>

      {error ? (
        <div className="flex flex-1 flex-col gap-2 px-4 py-3 text-body text-fg-muted">
          <p role="alert" className="m-0 text-label text-danger">
            {error}
          </p>
          {onRetry && (
            <button
              type="button"
              onClick={onRetry}
              className="self-start rounded-capsule border-0 bg-fill-regular px-3 py-1 text-label font-medium text-fg hover:bg-fill-hover"
            >
              Retry
            </button>
          )}
        </div>
      ) : loading && revisions.length === 0 ? (
        <div className="flex flex-1 items-start px-4 py-3 text-label text-fg-subtle">
          Loading description revisions...
        </div>
      ) : revisions.length === 0 ? (
        <div className="flex flex-1 items-start px-4 py-3 text-label text-fg-subtle">
          No description revisions yet. Revisions are recorded after editing pauses or everyone
          leaves.
        </div>
      ) : (
        <div
          role="listbox"
          aria-label="Description revisions"
          className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-2"
        >
          {revisions.map((revision) => {
            const isCurrent = revision.id === latestRevisionId;
            const isSelected = revision.id === selectedRevisionId;
            const authors = formatRevisionAuthors(revision.editors, members, currentAccountId);
            const when = formatRevisionTimestamp(revision.createdAt, now);

            return (
              <button
                key={revision.id}
                type="button"
                role="option"
                aria-selected={isSelected}
                onClick={() => onSelectRevision(revision)}
                className={cn(
                  "flex min-h-12 w-full cursor-pointer items-center gap-2.5 rounded-inner border-0 px-2 py-1.5 text-left text-body text-fg outline-none focus-visible:ring-2 focus-visible:ring-line-focus",
                  isSelected ? "bg-fill-selected" : "bg-transparent hover:bg-fill-hover",
                )}
              >
                <span
                  aria-hidden="true"
                  className="grid size-5 flex-none place-items-center rounded-capsule bg-fill-strong text-caption font-semibold text-fg"
                >
                  {authors.firstLetter}
                </span>
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate font-medium text-fg">
                    Revision {String(revision.revisionNumber)}
                  </span>
                  <span className="flex flex-wrap items-center gap-1 text-label leading-4 text-fg-subtle">
                    <span className="truncate">
                      {authors.label} &middot; {when}
                    </span>
                    {authors.hasFormerMember && (
                      <span className="inline-flex h-4 items-center rounded-capsule bg-fill-regular px-1.5 text-caption font-medium text-fg-muted">
                        Former member
                      </span>
                    )}
                  </span>
                </span>
                {isCurrent && (
                  <span className="inline-flex h-4.5 flex-none items-center rounded-capsule bg-fill-regular px-1.75 text-caption font-semibold text-fg-muted">
                    Current
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}

      {onLoadMore && !error && (
        <button
          type="button"
          onClick={onLoadMore}
          disabled={loading}
          className="mx-4 mt-2 self-start rounded-capsule border-0 bg-fill-regular px-3 py-1 text-label font-medium text-fg hover:bg-fill-hover"
        >
          Load older revisions
        </button>
      )}
      <div className="flex-none px-4 pt-2.5 pb-3.5 text-label leading-4 text-fg-subtle">
        Restoring creates a new revision. History is never rewritten.
      </div>
    </aside>
  );
}

/** Formats a loaded revision detail into the preview banner metadata for `TaskCollabDescriptionEditor`. */
export function buildRevisionPreviewMeta(
  revision: CollabRevisionDetail,
  members: readonly WorkspaceMember[],
  currentAccountId: string | null,
): { readonly authorsLabel: string; readonly dateLabel: string } {
  const authors = formatRevisionAuthors(revision.editors, members, currentAccountId);
  return {
    authorsLabel: authors.label,
    dateLabel: formatTaskDetailDate(revision.createdAt),
  };
}
