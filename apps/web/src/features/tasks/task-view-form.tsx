import {
  TASK_VIEW_LIMIT,
  TASK_VIEW_NAME_LIMIT,
  type TaskViewRow,
  type TaskViewVisibility,
} from "@sigo/tasks/contract";
import { useId, useState } from "react";

import { Button, Input, PopoverContent, RadioGroup, RadioGroupRow } from "../../ui/index.ts";
import type { TaskViewDraft } from "./task-view-actions.ts";

export type TaskViewFormTarget =
  | { readonly kind: "create" }
  | { readonly kind: "edit"; readonly view: TaskViewRow };

/** Names a new View, or changes the name of one and who sees it. */
export function TaskViewForm({
  target,
  views,
  workspaceName,
  currentAccountId,
  onSubmit,
  onClose,
}: {
  readonly target: TaskViewFormTarget;
  readonly views: readonly TaskViewRow[];
  readonly workspaceName: string;
  readonly currentAccountId: string | null;
  readonly onSubmit: (draft: TaskViewDraft) => void;
  readonly onClose: () => void;
}) {
  const id = useId();
  const edited = target.kind === "edit" ? target.view : undefined;
  const [name, setName] = useState(edited?.name ?? "");
  const [visibility, setVisibility] = useState<TaskViewVisibility>(edited?.visibility ?? "private");
  const canBePrivate =
    !edited || edited.visibility === "private" || edited.createdBy === currentAccountId;
  const joins = edited?.visibility !== visibility;
  const full =
    joins && views.filter((view) => view.visibility === visibility).length >= TASK_VIEW_LIMIT;
  const trimmed = name.trim();
  const tooLong = Array.from(trimmed).length > TASK_VIEW_NAME_LIMIT;
  const problem = tooLong
    ? `A name can have up to ${String(TASK_VIEW_NAME_LIMIT)} characters.`
    : full
      ? visibility === "private"
        ? `You have ${String(TASK_VIEW_LIMIT)} Views of your own here, the most you can have.`
        : `${workspaceName} has ${String(TASK_VIEW_LIMIT)} shared Views, the most it can have.`
      : undefined;
  const note = !canBePrivate
    ? "Only the person who made this View can make it private."
    : edited && joins && visibility === "private"
      ? "Nobody else will see this View any more."
      : undefined;
  const title = edited ? "Edit View" : "New View";

  return (
    <PopoverContent align="start" aria-labelledby={`${id}-title`} className="w-70 p-3.5">
      <form
        className="m-0 flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (!trimmed || problem) return;
          onSubmit({ name: trimmed, visibility });
          onClose();
        }}
      >
        <div className="flex flex-col gap-0.5">
          <h2 id={`${id}-title`} className="m-0 text-body font-semibold text-fg-on-popover">
            {title}
          </h2>
          {!edited && (
            <p className="m-0 text-label text-fg-muted">
              Keeps the filters, layout and sorting you see now.
            </p>
          )}
        </div>
        <div className="flex flex-col gap-1.5">
          <label htmlFor={`${id}-name`} className="text-label text-fg-muted">
            Name
          </label>
          <Input
            id={`${id}-name`}
            value={name}
            autoComplete="off"
            aria-invalid={tooLong}
            aria-describedby={problem ? `${id}-problem` : undefined}
            onChange={(event) => setName(event.currentTarget.value)}
          />
        </div>
        <div className="flex flex-col gap-1">
          <span id={`${id}-who`} className="text-label text-fg-muted">
            Who sees it
          </span>
          <RadioGroup
            aria-labelledby={`${id}-who`}
            className="gap-0.5"
            value={visibility}
            onValueChange={(next) => setVisibility(next === "workspace" ? "workspace" : "private")}
          >
            <RadioGroupRow value="private" disabled={!canBePrivate}>
              Only me
            </RadioGroupRow>
            <RadioGroupRow value="workspace">Everyone in {workspaceName}</RadioGroupRow>
          </RadioGroup>
        </div>
        {problem ? (
          <p id={`${id}-problem`} role="alert" className="m-0 text-label text-danger">
            {problem}
          </p>
        ) : (
          note && <p className="m-0 text-label text-fg-subtle">{note}</p>
        )}
        <div className="flex justify-end gap-2">
          <Button type="button" size="small" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            size="small"
            variant="primary"
            disabled={!trimmed || problem !== undefined}
          >
            {edited ? "Save" : "Create View"}
          </Button>
        </div>
      </form>
    </PopoverContent>
  );
}
