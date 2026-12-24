import {
  editTaskLabelLifecycleOptimistically,
  restoreTaskLabelOptimistically,
  undoTaskLabelLifecycleOptimistically,
} from "@sigo/tasks/client";
import {
  TASK_LABEL_RESTORE_WINDOW_MS,
  taskLabelNameSchema,
  type TaskLabelRow,
} from "@sigo/tasks/contract";
import {
  WorkspaceSyncMutationRejectedError,
  type WorkspaceSyncSession,
} from "@sigo/workspaces/headless";
import { useState } from "react";
import { z } from "zod";

import { Button, DropdownMenuItem, Input, cn } from "../../ui/index.ts";
import { useNow } from "../../ui/lib/clock.tsx";
import { TaskLabelDot } from "../tasks/index.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
const archiveDate = new Intl.DateTimeFormat("en", { month: "short", day: "numeric" });
const restoreConflictSchema = z.object({ nameConflict: z.literal(true) });

type LabelLifecycleNotice = {
  readonly title: string;
  readonly detail?: string;
  readonly operationId?: string;
  readonly undo?: () => void;
};

const deleteDetail = (count: number) =>
  `Removed from ${count} ${count === 1 ? "Task" : "Tasks"}. Restore it within 30 days.`;

function rejectionMessage(error: unknown): string {
  return error instanceof WorkspaceSyncMutationRejectedError
    ? error.rejection.reason
    : "Could not save the label.";
}

export function useWorkspaceLabelLifecycle(session: WorkspaceSyncSession) {
  const [notice, setNotice] = useState<LabelLifecycleNotice>();
  const [renameId, setRenameId] = useState<string>();

  function edit(kind: "archive" | "delete", label: TaskLabelRow, expectedCount: number) {
    const { mutationId, confirmed } = editTaskLabelLifecycleOptimistically(session, kind, label.id);
    const undo = () => {
      setNotice(undefined);
      void confirmed
        .then(({ label: current }) => {
          const at = kind === "archive" ? current.archivedAt : current.deletedAt;
          if (at === null) return;
          return undoTaskLabelLifecycleOptimistically(session, kind, label, mutationId, at);
        })
        .catch((error: unknown) => {
          setNotice({ title: "Could not undo", detail: rejectionMessage(error) });
        });
    };
    setNotice({
      operationId: mutationId,
      title: label.name + (kind === "archive" ? " archived" : " deleted"),
      detail: kind === "archive" ? "Tasks that have it keep it." : deleteDetail(expectedCount),
      undo,
    });
    void confirmed
      .then(({ taskCount }) => {
        if (taskCount === undefined || taskCount === expectedCount) return;
        setNotice((current) =>
          current?.operationId === mutationId
            ? { ...current, detail: deleteDetail(taskCount) }
            : current,
        );
      })
      .catch((error: unknown) => {
        setNotice((current) =>
          current?.operationId === mutationId ? { title: rejectionMessage(error) } : current,
        );
      });
  }

  function restore(label: TaskLabelRow, proposedName?: string) {
    setNotice(undefined);
    void restoreTaskLabelOptimistically(session, {
      id: label.id,
      ...(proposedName !== undefined && { name: proposedName }),
    })
      .then(() => {
        setRenameId(undefined);
      })
      .catch((error: unknown) => {
        if (
          error instanceof WorkspaceSyncMutationRejectedError &&
          restoreConflictSchema.safeParse(error.rejection.data).success
        ) {
          setRenameId(label.id);
          if (proposedName === undefined) return;
        }
        setNotice({ title: rejectionMessage(error) });
      });
  }

  return {
    notice,
    clearNotice: () => setNotice(undefined),
    renameId,
    requestName: setRenameId,
    edit,
    restore,
  };
}

export const LABEL_VIEWS = ["Active", "Archived", "Deleted"] as const;
export type LabelView = (typeof LABEL_VIEWS)[number];

export function LabelLifecycleTabs({
  selected,
  counts,
  onSelect,
}: {
  readonly selected: LabelView;
  readonly counts: Readonly<Record<LabelView, number>>;
  readonly onSelect: (view: LabelView) => void;
}) {
  return (
    <div
      role="group"
      aria-label="Label lifecycle"
      className="mr-auto flex rounded-capsule bg-fill-regular p-0.5"
    >
      {LABEL_VIEWS.map((view) => (
        <button
          key={view}
          type="button"
          aria-pressed={selected === view}
          className={cn(
            "cursor-pointer rounded-capsule border-0 bg-transparent px-3 py-1 text-label text-fg-muted outline-none focus-visible:ring-2 focus-visible:ring-line-focus",
            selected === view && "bg-surface-popover font-semibold text-fg",
          )}
          onClick={() => onSelect(view)}
        >
          {view} <span className="ml-0.5 font-normal text-fg-subtle">{counts[view]}</span>
        </button>
      ))}
    </div>
  );
}

export function PastWorkspaceLabels({
  view,
  labels,
  counts,
  renameId,
  hasName,
  onRequestName,
  onRestore,
}: {
  readonly view: "Archived" | "Deleted";
  readonly labels: readonly TaskLabelRow[];
  readonly counts: ReadonlyMap<string, number>;
  readonly renameId: string | undefined;
  readonly hasName: (name: string) => boolean;
  readonly onRequestName: (id: string | undefined) => void;
  readonly onRestore: (label: TaskLabelRow, name?: string) => void;
}) {
  const now = useNow(view === "Deleted");
  return (
    <>
      <p className="m-0 px-3 py-2 text-label text-fg-muted">
        {view === "Archived"
          ? "Tasks keep archived labels and filters still find them. The picker no longer offers them."
          : "Deleted labels can be restored for 30 days, with the Tasks they were on."}
      </p>
      <ul className="m-0 list-none p-0">
        {labels.map((label) => {
          const remaining =
            label.deletedAt === null
              ? null
              : Math.max(
                  0,
                  Math.ceil(
                    // The shared clock can be up to a minute behind the deletion.
                    (label.deletedAt +
                      TASK_LABEL_RESTORE_WINDOW_MS -
                      Math.max(now, label.deletedAt)) /
                      DAY_MS,
                  ),
                );
          const count = counts.get(label.id) ?? 0;
          const archiveTime =
            label.archivedAt === null ? "" : "Archived " + archiveDate.format(label.archivedAt);
          return (
            <li key={label.id} aria-label={label.name}>
              <div className="grid min-h-9 grid-cols-[auto_minmax(0,9rem)_minmax(0,1fr)_auto_auto] items-center gap-3 rounded-row px-2 hover:bg-fill-faint max-sm:grid-cols-[auto_minmax(0,1fr)_auto_auto]">
                <TaskLabelDot color={label.color} archived />
                <span className="truncate font-medium text-fg-muted">{label.name}</span>
                <span className="truncate text-label text-fg-subtle max-sm:hidden">
                  {label.description}
                </span>
                <span className="text-label text-fg-subtle">
                  {count} {count === 1 ? "Task" : "Tasks"} {" · "}
                  {remaining === null
                    ? archiveTime
                    : `${remaining} ${remaining === 1 ? "day" : "days"} left`}
                </span>
                <Button
                  type="button"
                  variant="secondary"
                  size="small"
                  disabled={remaining === 0}
                  onClick={() => {
                    if (view === "Deleted" && hasName(label.name)) onRequestName(label.id);
                    else onRestore(label);
                  }}
                >
                  Restore
                </Button>
              </div>
              {renameId === label.id && (
                <RestoreLabelName
                  label={label}
                  hasName={hasName}
                  onCancel={() => onRequestName(undefined)}
                  onRestore={(name) => onRestore(label, name)}
                />
              )}
            </li>
          );
        })}
      </ul>
    </>
  );
}

function RestoreLabelName({
  label,
  hasName,
  onCancel,
  onRestore,
}: {
  readonly label: TaskLabelRow;
  readonly hasName: (name: string) => boolean;
  readonly onCancel: () => void;
  readonly onRestore: (name: string) => void;
}) {
  const [name, setName] = useState("");
  const valid = taskLabelNameSchema.safeParse(name).success && !hasName(name);
  return (
    <form
      className="mt-0.5 flex flex-col gap-2 rounded-row border border-line bg-surface-popover p-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (valid) onRestore(name.trim());
      }}
    >
      <p className="m-0 text-body text-fg-muted">
        {`Another label is named ${label.name} now. Restore this one under a new name.`}
      </p>
      <div className="flex items-center gap-2">
        <Input
          ref={(node) => {
            if (node && node.value === "") node.focus();
          }}
          aria-label="New label name"
          value={name}
          onChange={(event) => setName(event.currentTarget.value)}
          placeholder={label.name}
          className="min-w-0 flex-1"
        />
        <Button type="button" variant="secondary" size="small" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" size="small" disabled={!valid}>
          Restore
        </Button>
      </div>
    </form>
  );
}

export function WorkspaceLabelLifecycleItems({
  onSelect,
}: {
  readonly onSelect: (kind: "archive" | "delete") => void;
}) {
  return (
    <>
      <DropdownMenuItem onSelect={() => onSelect("archive")}>Archive</DropdownMenuItem>
      <DropdownMenuItem onSelect={() => onSelect("delete")}>Delete</DropdownMenuItem>
    </>
  );
}
