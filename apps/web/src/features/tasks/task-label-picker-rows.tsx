import { taskLabelNameKey, type TaskLabelRow } from "@sigo/tasks/contract";
import { Check } from "lucide-react";
import { Fragment } from "react";

import { cn } from "../../ui/index.ts";
import { TaskLabelDot } from "./task-label-chip.tsx";
import type { TaskLabelOption } from "./task-label-picker-options.ts";

export const taskLabelPickerRowClass =
  "task-label-picker-row flex w-full items-center rounded-row border-0 bg-transparent text-left text-body text-fg-on-popover outline-none";

export function labelPickerOptionKey(id: string): string {
  return "label-" + id;
}

export function TaskLabelPickerRows({
  options,
  assigned,
  assignmentIds,
  merge,
  focusedKey,
  optionId,
  queryName,
  onChoose,
}: {
  readonly options: readonly TaskLabelOption[];
  readonly assigned: readonly TaskLabelRow[];
  readonly assignmentIds: ReadonlySet<string>;
  readonly merge: boolean;
  readonly focusedKey: string | null;
  readonly optionId: (key: string) => string;
  readonly queryName: string;
  readonly onChoose: (key: string) => void;
}) {
  return (
    <>
      {options.map(({ label, match, section, group }, index) => {
        const key = labelPickerOptionKey(label.id);
        const checked = assignmentIds.has(label.id);
        const previous = options[index - 1];
        const heading =
          section &&
          section !== "Assigned" &&
          (section !== previous?.section ||
            (section === "Group" && group?.id !== previous?.group?.id));
        const single = group?.selection === "one";
        const replaced =
          single && !checked && focusedKey === key
            ? assigned.filter((current) => current.groupId === group.id).map(({ name }) => name)
            : [];
        const trail =
          replaced.length > 0
            ? "Replaces " + new Intl.ListFormat("en").format(replaced)
            : match === "similar"
              ? "Similar name"
              : section !== "Group"
                ? group?.name
                : undefined;
        return (
          <Fragment key={label.id}>
            {heading && (
              <div
                role="presentation"
                className="task-label-picker-heading flex justify-between text-label text-fg-subtle"
              >
                <span className="font-semibold">{section === "Group" ? group?.name : section}</span>
                {section === "Group" && single && <span>One per Task</span>}
              </div>
            )}
            <button
              type="button"
              role="option"
              tabIndex={-1}
              id={optionId(key)}
              aria-selected={merge ? undefined : checked}
              aria-label={
                group
                  ? [
                      label.name,
                      group.name,
                      ...(single ? ["one per Task"] : []),
                      ...(replaced.length > 0 ? [trail] : []),
                    ].join(", ")
                  : undefined
              }
              className={cn(
                taskLabelPickerRowClass,
                "cursor-pointer hover:bg-fill-hover",
                focusedKey === key && (merge ? "bg-fill-selected" : "bg-fill-hover"),
              )}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => onChoose(key)}
            >
              {!merge && (
                <span
                  aria-hidden="true"
                  className={cn(
                    "task-label-picker-mark grid flex-none place-items-center border border-line-control",
                    single ? "rounded-capsule" : "rounded-inner",
                    checked && "border-fill-primary bg-fill-primary text-fg-on-primary",
                  )}
                >
                  {checked &&
                    (single ? (
                      <span className="task-label-picker-selection-dot rounded-capsule bg-surface-popover" />
                    ) : (
                      <Check className="size-2.5" />
                    ))}
                </span>
              )}
              <TaskLabelDot color={label.color} />
              <span
                className={cn(
                  "truncate",
                  (match === "name" || match === "similar") && "text-accent",
                )}
              >
                {label.name}
              </span>
              {match === "description" && (
                <span className="min-w-0 flex-1 truncate text-label text-fg-subtle">
                  {descriptionMatch(label.description, queryName)}
                </span>
              )}
              {trail && (
                <span
                  className={cn(
                    "ml-auto min-w-0 truncate text-label text-fg-subtle",
                    replaced.length > 0 && "text-fg-muted",
                    match === "group" && replaced.length === 0 && "text-accent",
                  )}
                >
                  {trail}
                </span>
              )}
            </button>
          </Fragment>
        );
      })}
    </>
  );
}

function descriptionMatch(description: string, query: string): string {
  const offset = taskLabelNameKey(description).indexOf(taskLabelNameKey(query));
  if (offset < 20) return description;

  // Map the folded offset back to the displayed text before selecting a word boundary.
  let from = 0;
  let to = description.length;
  while (from < to) {
    const middle = Math.floor((from + to) / 2);
    if (taskLabelNameKey(description.slice(0, middle)).length >= offset) to = middle;
    else from = middle + 1;
  }
  const start = description.lastIndexOf(" ", Math.max(0, from - 6));
  if (start >= 0) return "…" + description.slice(start);
  return from >= 20 ? "…" + description.slice(from) : description;
}
