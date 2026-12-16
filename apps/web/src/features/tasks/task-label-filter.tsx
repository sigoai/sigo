import {
  compareGroupedTaskLabels,
  compareTaskLabels,
  isCanonicalTaskLabel,
  TASK_LABEL_MATCH_MODES,
  taskLabelNameKey,
  taskLabelFilterOptionKey,
  type TaskLabelFilter,
  type TaskLabelFilterOption,
  type TaskLabelMatchMode,
  type TaskLabelGroupRow,
  type TaskLabelGroupFilterOption,
  type TaskLabelRow,
} from "@sigo/tasks/contract";
import { Check, ChevronDown, X } from "lucide-react";
import { Fragment, useId, useRef, useState, type ReactNode } from "react";

import { cn, Popover, PopoverContent, PopoverTrigger } from "../../ui/index.ts";
import { TaskLabelDot } from "./task-label-chip.tsx";
import { FILTER_CHIP_CLASS } from "./task-list-filters.ts";
import { isTaskComposingKey } from "./task-undo-stack.ts";

const matches: Record<TaskLabelMatchMode, string> = {
  any: "any of",
  all: "all of",
  none: "none of",
};
const noLabels = { id: null, name: "No labels", nameKey: "no labels" } as const;
type LabelOption =
  | TaskLabelRow
  | typeof noLabels
  | { readonly name: string; readonly id: TaskLabelGroupFilterOption };

export interface TaskLabelFilterOptions {
  readonly value: TaskLabelFilter;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly labels: readonly TaskLabelRow[];
  readonly groups: ReadonlyMap<string, TaskLabelGroupRow>;
  readonly groupOptions?: ReadonlyMap<string, TaskLabelGroupFilterOption> | undefined;
  readonly counts: ReadonlyMap<TaskLabelFilterOption, number>;
  readonly onChange: (value: TaskLabelFilter) => void;
  readonly onClear: () => void;
}

export function TaskLabelFilterButton({
  options,
  restoreFocus,
}: {
  readonly options: TaskLabelFilterOptions;
  readonly restoreFocus: () => boolean;
}) {
  const { value, labels, groups, onClear, open, onOpenChange } = options;
  const labelsById = new Map(labels.map((label) => [label.id, label]));
  const summary: ReactNode[] = [];
  const modeTitles: string[] = [];
  const activeModes = TASK_LABEL_MATCH_MODES.filter((mode) => value[mode].length > 0);
  for (const mode of activeModes) {
    const selected = value[mode].flatMap((id) => {
      const group = id !== null && typeof id !== "string" ? groups.get(id.groupId) : undefined;
      const label: LabelOption | undefined =
        id === null
          ? noLabels
          : typeof id === "string"
            ? labelsById.get(id)
            : group && { name: group.name, id };
      return label ? [label] : [];
    });
    if (selected.length === 0) continue;
    modeTitles.push(matches[mode] + " " + selected.map(({ name }) => name).join(" "));
    summary.push(
      <span key={mode} className="text-fg-muted">
        {matches[mode]}
      </span>,
      ...selected.map((label, index) => (
        <span
          key={taskLabelFilterOptionKey(label.id)}
          className="inline-flex items-center gap-1 font-medium"
        >
          {"color" in label && (
            <TaskLabelDot color={label.color} archived={label.archivedAt !== null} />
          )}
          {label.name}
          {index === selected.length - 1 && mode !== activeModes.at(-1) ? "," : ""}
        </span>
      )),
    );
  }
  const active = modeTitles.length > 0;
  const title = active ? "Labels " + modeTitles.join(", ") : "Labels";

  return (
    <div
      className={cn(
        "min-w-0 items-center",
        active
          ? "flex rounded-capsule bg-fill-selected"
          : open
            ? "flex flex-none"
            : "hidden flex-none @min-[56rem]:flex",
      )}
    >
      <Popover open={open} onOpenChange={onOpenChange}>
        <PopoverTrigger asChild>
          <button
            type="button"
            aria-label={title}
            title={title}
            className={cn(
              FILTER_CHIP_CLASS,
              "min-w-0 whitespace-nowrap",
              active
                ? "gap-1 bg-transparent pr-1 text-fg"
                : "bg-fill-regular text-fg-muted hover:bg-fill-hover",
            )}
          >
            <span className={active ? "text-fg-subtle" : undefined}>Labels</span>
            {active ? (
              <span className="flex min-w-0 items-center gap-1.5 overflow-hidden">{summary}</span>
            ) : (
              <ChevronDown aria-hidden="true" className="size-2.5 flex-none text-fg-subtle" />
            )}
          </button>
        </PopoverTrigger>
        {open && (
          <PopoverContent
            aria-label="Filter by label"
            align="start"
            className="w-80 max-w-[calc(100vw-1rem)] gap-0 p-0"
            onCloseAutoFocus={(event) => {
              if (restoreFocus()) event.preventDefault();
            }}
          >
            <TaskLabelFilterPicker {...options} />
          </PopoverContent>
        )}
      </Popover>
      {active && (
        <button
          type="button"
          aria-label="Clear the Labels filter"
          onClick={onClear}
          className="mr-0.5 grid size-5.5 flex-none cursor-pointer place-items-center rounded-capsule border-0 bg-transparent p-0 text-fg-muted outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus"
        >
          <X aria-hidden="true" className="size-2.5" />
        </button>
      )}
    </div>
  );
}

function TaskLabelFilterPicker({
  value,
  labels,
  groups,
  groupOptions,
  counts,
  onChange,
}: TaskLabelFilterOptions) {
  const listId = useId();
  const input = useRef<HTMLInputElement>(null);
  const [mode, setMode] = useState<TaskLabelMatchMode>("any");
  const [query, setQuery] = useState("");
  const [activeId, setActiveId] = useState<string>();
  const key = taskLabelNameKey(query);
  const matchingLabels = labels
    .filter(
      (label) =>
        isCanonicalTaskLabel(label) &&
        (label.nameKey.includes(key) ||
          taskLabelNameKey(label.description).includes(key) ||
          (label.groupId !== null && groups.get(label.groupId)?.nameKey.includes(key))),
    )
    .sort((a, b) => compareGroupedTaskLabels(a, b, groups));
  const archived = matchingLabels.filter(({ archivedAt }) => archivedAt !== null);
  const activeLabels = matchingLabels.filter(({ archivedAt }) => archivedAt === null);
  const groupRows: LabelOption[] = [];
  for (const group of [...groups.values()].sort(compareTaskLabels)) {
    const id = groupOptions?.get(group.id);
    if (id && (!key || group.nameKey.includes(key))) groupRows.push({ name: group.name, id });
    groupRows.push(...activeLabels.filter(({ groupId }) => groupId === group.id));
  }
  const visible: LabelOption[] = [
    ...(noLabels.nameKey.includes(key) ? [noLabels] : []),
    ...groupRows,
    ...activeLabels.filter(({ groupId }) => groupId === null || !groups.has(groupId)),
    ...archived,
  ];
  const heldBy = new Map<string, TaskLabelMatchMode>();
  for (const candidate of TASK_LABEL_MATCH_MODES) {
    for (const id of value[candidate]) heldBy.set(taskLabelFilterOptionKey(id), candidate);
  }
  const active = visible.find(({ id }) => taskLabelFilterOptionKey(id) === activeId) ?? visible[0];
  const optionId = (id: TaskLabelFilterOption) => listId + "-" + taskLabelFilterOptionKey(id);

  function toggle(id: TaskLabelFilterOption) {
    const itemKey = taskLabelFilterOptionKey(id);
    const selected = heldBy.get(itemKey);
    const next = { ...value };
    if (selected)
      next[selected] = value[selected].filter(
        (option) => taskLabelFilterOptionKey(option) !== itemKey,
      );
    if (selected !== mode) next[mode] = [...value[mode], id];
    setActiveId(itemKey);
    onChange(next);
  }

  return (
    <>
      <div className="flex h-11 items-center gap-2 border-b border-line px-3.5">
        <input
          ref={input}
          role="combobox"
          aria-label="Filter by label"
          aria-expanded="true"
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={active ? optionId(active.id) : undefined}
          placeholder="Filter by label"
          className="min-w-0 flex-1 border-0 bg-transparent p-0 text-body-lg text-fg-on-popover outline-none placeholder:text-fg-subtle"
          value={query}
          onChange={(event) => {
            setQuery(event.currentTarget.value);
            setActiveId(undefined);
          }}
          onKeyDown={(event) => {
            if (isTaskComposingKey(event)) return;
            if (event.key === "Enter" && active) {
              event.preventDefault();
              toggle(active.id);
            }
            if ((event.key === "ArrowDown" || event.key === "ArrowUp") && active) {
              event.preventDefault();
              const index = visible.indexOf(active) + (event.key === "ArrowDown" ? 1 : -1);
              const next = visible[index];
              if (next) {
                setActiveId(taskLabelFilterOptionKey(next.id));
                document.getElementById(optionId(next.id))?.scrollIntoView?.({ block: "nearest" });
              }
            }
          }}
        />
        {query && (
          <button
            type="button"
            aria-label="Clear search"
            className="grid size-5 cursor-pointer place-items-center rounded-capsule border-0 bg-fill-regular p-0 text-fg-muted outline-none focus-visible:ring-2 focus-visible:ring-line-focus"
            onClick={() => {
              setQuery("");
              setActiveId(undefined);
              input.current?.focus();
            }}
          >
            <X aria-hidden="true" className="size-2.5" />
          </button>
        )}
      </div>
      <div className="px-2 pt-2 pb-1.5">
        <div
          role="radiogroup"
          aria-label="Match"
          className="grid h-7 grid-cols-3 gap-0.5 rounded-capsule bg-fill-regular p-0.5"
        >
          {TASK_LABEL_MATCH_MODES.map((option, index) => (
            <button
              key={option}
              type="button"
              role="radio"
              aria-checked={mode === option}
              aria-label={
                matches[option] +
                (value[option].length === 0
                  ? ""
                  : ", " +
                    value[option].length +
                    (value[option].length === 1 ? " label" : " labels"))
              }
              tabIndex={mode === option ? 0 : -1}
              className={cn(
                "cursor-pointer rounded-capsule border-0 bg-transparent text-label text-fg-muted outline-none focus-visible:ring-2 focus-visible:ring-line-focus",
                mode === option && "bg-fill-segment-on font-semibold text-fg-on-popover",
              )}
              onClick={() => setMode(option)}
              onKeyDown={(event) => {
                if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
                event.preventDefault();
                const direction = event.key === "ArrowRight" ? 1 : -1;
                const target =
                  (index + direction + TASK_LABEL_MATCH_MODES.length) %
                  TASK_LABEL_MATCH_MODES.length;
                const next = TASK_LABEL_MATCH_MODES[target];
                if (next) setMode(next);
                event.currentTarget.parentElement?.querySelectorAll("button")[target]?.focus();
              }}
            >
              {matches[option]}
              {value[option].length > 0 && (
                <span className="ml-1 font-normal text-fg-subtle tabular-nums">
                  {value[option].length}
                </span>
              )}
            </button>
          ))}
        </div>
      </div>
      <div
        id={listId}
        role="listbox"
        aria-label="Labels"
        aria-multiselectable="true"
        className="max-h-84 overflow-y-auto p-1"
      >
        {visible.map((label) => {
          const isArchived = "archivedAt" in label && label.archivedAt !== null;
          const holder = heldBy.get(taskLabelFilterOptionKey(label.id));
          const checked = holder === mode;
          const count = counts.get(label.id) ?? 0;
          const heldElsewhere = holder && holder !== mode ? matches[holder] : undefined;
          return (
            <Fragment key={optionId(label.id)}>
              {label.id === archived[0]?.id && (
                <div
                  role="presentation"
                  className="px-2.5 pt-2 text-label font-semibold text-fg-subtle"
                >
                  Archived
                </div>
              )}
              <button
                id={optionId(label.id)}
                type="button"
                role="option"
                tabIndex={-1}
                aria-selected={checked}
                aria-label={
                  label.name +
                  (isArchived ? ", archived" : "") +
                  (heldElsewhere ? ", " + heldElsewhere : "") +
                  ", " +
                  count +
                  (count === 1 ? " open Task" : " open Tasks")
                }
                className={cn(
                  "flex min-h-8 w-full cursor-pointer items-center gap-2 rounded-row border-0 bg-transparent px-2.5 text-left text-body text-fg-on-popover hover:bg-fill-hover",
                  active?.id === label.id && "bg-fill-hover",
                )}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => toggle(label.id)}
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    "grid size-4 flex-none place-items-center rounded-inner",
                    checked ? "bg-fill-primary text-fg-on-primary" : "border border-line-control",
                  )}
                >
                  {checked && <Check className="size-2.5" />}
                </span>
                {"color" in label && <TaskLabelDot color={label.color} archived={isArchived} />}
                <span className="min-w-0 flex-1 truncate" title={label.name}>
                  {label.name}
                </span>
                {"groupId" in label && label.groupId !== null && groups.has(label.groupId) && (
                  <span className="min-w-0 truncate text-label text-fg-subtle">
                    {groups.get(label.groupId)?.name}
                  </span>
                )}
                {heldElsewhere && (
                  <span className="flex-none text-label text-fg-muted">{heldElsewhere}</span>
                )}
                <span className="min-w-4 flex-none text-right text-label text-fg-subtle tabular-nums">
                  {count}
                </span>
              </button>
            </Fragment>
          );
        })}
        {visible.length === 0 && <p className="m-0 p-2 text-body text-fg-muted">No labels match</p>}
      </div>
    </>
  );
}
