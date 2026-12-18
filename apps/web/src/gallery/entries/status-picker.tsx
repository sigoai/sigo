import type { TaskStatusRow, TaskStatusRole } from "@sigo/tasks/contract";

import { StatusPicker } from "../../ui/index.ts";
import type { GalleryGroup } from "../entry.ts";
import { GalleryState } from "../gallery-frame.tsx";

const NOW = Date.UTC(2026, 11, 18);

function status(
  id: string,
  name: string,
  description: string,
  color: TaskStatusRow["color"],
  category: TaskStatusRow["category"],
  position: number,
  roles: readonly TaskStatusRole[] = [],
): TaskStatusRow {
  return {
    id,
    name,
    nameKey: name.toLowerCase(),
    description,
    color,
    category,
    position,
    roles: [...roles],
    mergedIntoId: null,
    deletedAt: null,
    createdBy: "mei",
    updatedBy: "mei",
    createdAt: NOW,
    updatedAt: NOW,
  };
}

const BACKLOG = status(
  "status_backlog",
  "Backlog",
  "Worth doing some day. Nobody has planned it yet.",
  "label-gray",
  "backlog",
  0,
);
const PLANNED = status(
  "status_planned",
  "Planned",
  "Agreed to do, but not picked for this week.",
  "label-gray",
  "unstarted",
  0,
  ["new_task"],
);
const NEXT_UP = status(
  "status_next_up",
  "Next up",
  "Picked for this week. Start these first.",
  "label-teal",
  "unstarted",
  1,
);
const IN_PROGRESS = status(
  "status_in_progress",
  "In progress",
  "Someone or a Bot is working on it.",
  "label-yellow",
  "started",
  0,
  ["work_started"],
);
const IN_REVIEW = status(
  "status_in_review",
  "In review",
  "A delivery waits for its reviewer.",
  "label-blue",
  "started",
  1,
  ["review_requested"],
);
const CHANGES_REQUESTED = status(
  "status_changes_requested",
  "Changes requested",
  "The reviewer asked for changes. The owner picks it up again.",
  "label-red",
  "started",
  2,
  ["changes_requested"],
);
const STAGING = status(
  "status_staging",
  "Staging",
  "Merged after review and on staging. Check it there before the release.",
  "label-violet",
  "started",
  3,
);
const ACCEPTED = status(
  "status_accepted",
  "Accepted",
  "The work is done and accepted, by review or by hand.",
  "label-green",
  "completed",
  0,
  ["accepted"],
);
const CANCELED = status("status_canceled", "Canceled", "", "label-gray", "canceled", 0, [
  "canceled",
]);
const DUPLICATE = status(
  "status_duplicate",
  "Duplicate",
  "The same work as another Task. Link to it.",
  "label-gray",
  "canceled",
  1,
  ["duplicate"],
);

const STATUSES = [
  BACKLOG,
  PLANNED,
  NEXT_UP,
  IN_PROGRESS,
  IN_REVIEW,
  CHANGES_REQUESTED,
  STAGING,
  ACCEPTED,
  CANCELED,
  DUPLICATE,
] as const;

const COUNTS = new Map<string, number>([
  [BACKLOG.id, 2],
  [PLANNED.id, 2],
  [NEXT_UP.id, 2],
  [IN_PROGRESS.id, 2],
  [IN_REVIEW.id, 2],
  [CHANGES_REQUESTED.id, 1],
  [STAGING.id, 4],
  [ACCEPTED.id, 12],
  [CANCELED.id, 3],
  [DUPLICATE.id, 1],
]);

const OPEN_CATEGORIES = new Set(["backlog", "unstarted", "started"]);
const noop = () => {};

function StatusPickerGallery() {
  return (
    <>
      <GalleryState title="Menu" code="state=menu">
        <StatusPicker
          mode="menu"
          statuses={STATUSES}
          currentId={IN_REVIEW.id}
          initialHighlightId={STAGING.id}
          onManageStatuses={noop}
        />
      </GalleryState>
      <GalleryState title="Search" code="state=search">
        <StatusPicker
          mode="menu"
          statuses={STATUSES}
          currentId={IN_REVIEW.id}
          initialQuery="rev"
          onManageStatuses={noop}
        />
      </GalleryState>
      <GalleryState title="Filter" code="state=filter">
        <StatusPicker
          mode="filter"
          statuses={STATUSES}
          selectedIds={[IN_PROGRESS.id, IN_REVIEW.id, CHANGES_REQUESTED.id, STAGING.id, NEXT_UP.id]}
          counts={COUNTS}
          initialHighlightId={NEXT_UP.id}
        />
      </GalleryState>
      <GalleryState title="Role" code="state=role">
        <StatusPicker
          mode="role"
          placeholder="New Tasks start in…"
          statuses={STATUSES}
          currentId={PLANNED.id}
          initialHighlightId={NEXT_UP.id}
          keep={(entry) => entry.category === "backlog" || entry.category === "unstarted"}
          why="New Tasks can only start in a Backlog or Unstarted status."
        />
      </GalleryState>
      <GalleryState title="Delete" code="state=delete">
        <StatusPicker
          mode="delete"
          placeholder="Move 4 Tasks to…"
          statuses={STATUSES}
          source={{ id: STAGING.id, name: "Staging", taskCount: 4 }}
          initialHighlightId={IN_REVIEW.id}
          keep={(entry) => OPEN_CATEGORIES.has(entry.category) && entry.id !== STAGING.id}
        />
      </GalleryState>
      <GalleryState title="Delete role" code="state=delete-role">
        <StatusPicker
          mode="delete"
          placeholder="Move 2 Tasks to…"
          statuses={STATUSES}
          source={{
            id: IN_REVIEW.id,
            name: "In review",
            taskCount: 2,
            roles: ["Review requests"],
          }}
          initialHighlightId={STAGING.id}
          keep={(entry) => entry.category === "started" && entry.id !== IN_REVIEW.id}
          why="It holds Review requests, so it can only go to a Started status."
        />
      </GalleryState>
    </>
  );
}

export const statusPickerEntries = {
  "status-picker": { covers: [StatusPicker], render: StatusPickerGallery },
} satisfies GalleryGroup;
