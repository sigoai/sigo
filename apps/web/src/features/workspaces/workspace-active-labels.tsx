import {
  resolveTaskLabels,
  type TaskLabelGroupRow,
  type TaskLabelRow,
  type TaskRow,
} from "@sigo/tasks/contract";
import type { ReactNode } from "react";

import { Button, cn } from "../../ui/index.ts";
import {
  WorkspaceLabelGroupHeading,
  WorkspaceStarterLabelAction,
} from "./workspace-label-group-controls.tsx";
import { ROW_GRID } from "./workspace-label-settings-row.tsx";

export function WorkspaceActiveLabels({
  sections,
  ungrouped,
  groupForm,
  groupEditorId,
  onRename,
  onSelection,
  onDelete,
  renderLabel,
}: {
  readonly sections: readonly { group: TaskLabelGroupRow; labels: readonly TaskLabelRow[] }[];
  readonly ungrouped: readonly TaskLabelRow[];
  readonly groupForm: ReactNode;
  readonly groupEditorId: string | undefined;
  readonly onRename: (group: TaskLabelGroupRow) => void;
  readonly onSelection: (id: string, selection: TaskLabelGroupRow["selection"]) => void;
  readonly onDelete: (id: string) => void;
  readonly renderLabel: (label: TaskLabelRow) => ReactNode;
}) {
  if (!sections.length && !ungrouped.length) return null;
  return (
    <>
      <div aria-hidden="true" className={cn(ROW_GRID, "h-6 text-label text-fg-subtle")}>
        <span className="col-start-4 text-right max-sm:col-start-3">Tasks</span>
        <span className="truncate">Last changed</span>
      </div>
      {[
        ...sections,
        ...(ungrouped.length > 0 ? [{ group: undefined, labels: ungrouped }] : []),
      ].map(({ group, labels }) => (
        <div key={group ? "group-" + group.id : "ungrouped"}>
          {group ? (
            groupEditorId === group.id ? (
              groupForm
            ) : (
              <WorkspaceLabelGroupHeading
                group={group}
                count={labels.length}
                onRename={() => onRename(group)}
                onSelection={(selection) => onSelection(group.id, selection)}
                onDelete={() => onDelete(group.id)}
              />
            )
          ) : (
            sections.length > 0 && (
              <h3 className="m-0 flex h-8 items-center gap-2 rounded-row bg-fill-faint px-3 text-body font-semibold">
                Other labels{" "}
                <span className="text-label font-normal text-fg-subtle tabular-nums">
                  {labels.length}
                </span>
              </h3>
            )
          )}
          <ul className="m-0 list-none p-0">{labels.map(renderLabel)}</ul>
        </div>
      ))}
    </>
  );
}

export function WorkspaceEmptyLabels({
  query,
  empty,
  atCapacity,
  onStarter,
  onCreate,
}: {
  readonly query: string;
  readonly empty: boolean;
  readonly atCapacity: boolean;
  readonly onStarter: () => void;
  readonly onCreate: () => void;
}) {
  return (
    <div className="mt-32 flex flex-col items-center gap-3 text-center">
      {query && (
        <p className="m-0 text-body text-fg-muted">{`No active label matches "${query}".`}</p>
      )}
      {!query && empty && <WorkspaceStarterLabelAction onAdd={onStarter} />}
      {query && (
        <Button
          type="button"
          variant="secondary"
          size="small"
          disabled={atCapacity}
          onClick={onCreate}
        >
          {`Create "${query}"`}
        </Button>
      )}
    </div>
  );
}

export function countWorkspaceLabels(
  labels: readonly TaskLabelRow[],
  tasks: readonly TaskRow[],
): ReadonlyMap<string, number> {
  const byId = new Map(labels.map((label) => [label.id, { ...label, deletedAt: null }]));
  const next = new Map<string, number>();
  for (const task of tasks) {
    if (task.deletedAt !== null) continue;
    for (const { id } of resolveTaskLabels(task.labelIds, byId))
      next.set(id, (next.get(id) ?? 0) + 1);
  }
  return next;
}
