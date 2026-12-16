import {
  WORKSPACE_TASK_LABEL_LIMIT_MESSAGE,
  compareGroupedTaskLabels,
  isCanonicalTaskLabel,
  STARTER_TASK_LABELS,
  leastUsedTaskLabelColor,
  taskLabelNameKey,
  type TaskLabelGroupRow,
  type TaskLabelRow,
} from "@sigo/tasks/contract";
import { Check, Plus, Tag, X } from "lucide-react";
import { Fragment, useId, useRef, useState, type KeyboardEvent, type RefObject } from "react";

import { Button, Kbd, cn } from "../../ui/index.ts";
import { TaskLabelDot } from "./task-label-chip.tsx";
import { taskLabelPickerOptions } from "./task-label-picker-options.ts";
import { isTaskComposingKey } from "./task-undo-stack.ts";
import { useOptionalWorkspaceTasksSession } from "./workspace-tasks-sync-context.tsx";

const CREATE_OPTION = "create";
const LABEL_OPTION_PREFIX = "label-";
const ROW_CLASS =
  "flex min-h-8 w-full items-center gap-2.5 rounded-row border-0 bg-transparent px-2.5 text-left text-body leading-4.5 text-fg-on-popover outline-none";

export function TaskLabelPicker({
  labels,
  groups,
  assigned,
  onAddStarterLabels,
  inputRef,
  getSuggestions,
  getRecent,
  mergePreview,
  onToggle,
  onCreate,
  onEscape,
}: {
  readonly labels: readonly TaskLabelRow[];
  readonly groups: ReadonlyMap<string, TaskLabelGroupRow>;
  readonly onAddStarterLabels?: (() => void) | undefined;
  readonly assigned: readonly TaskLabelRow[];
  readonly inputRef: RefObject<HTMLInputElement | null>;
  readonly getSuggestions?: (() => readonly string[]) | undefined;
  readonly getRecent?: (() => readonly string[]) | undefined;
  readonly onToggle: (id: string, add: boolean) => void;
  readonly onCreate?: ((name: string) => void) | undefined;
  readonly mergePreview?: { readonly name: string; readonly taskCount: number };
  readonly onEscape: () => void;
}) {
  const prompt = mergePreview ? `Merge ${mergePreview.name} into…` : "Search or create a label";
  const manageLabels = useOptionalWorkspaceTasksSession()?.onManageLabels;
  const listId = useId();
  const descriptionId = useId();
  const [openingAssignments] = useState(() => new Set(assigned.map(({ id }) => id)));
  const [{ suggested, recent, openingOrder }] = useState(() => ({
    suggested: getSuggestions?.() ?? [],
    recent: getRecent?.() ?? [],
    openingOrder: [...labels]
      .sort((a, b) => compareGroupedTaskLabels(a, b, groups))
      .map(({ id }) => id),
  }));
  const [query, setQuery] = useState("");
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const composing = useRef(false);
  const {
    options,
    name,
    showCreate: canCreate,
    atCapacity,
    invalidName,
  } = taskLabelPickerOptions(
    labels,
    groups,
    openingAssignments,
    query,
    suggested,
    recent,
    openingOrder,
  );
  const showCreate = !mergePreview && canCreate;
  const assignmentIds = new Set(assigned.map(({ id }) => id));
  const createDisabled = atCapacity || invalidName;
  const empty = !mergePreview && !query && !labels.some(isCanonicalTaskLabel);
  const keys = options.map(({ label }) => LABEL_OPTION_PREFIX + label.id);
  if (showCreate && !createDisabled) keys.push(CREATE_OPTION);
  const defaultOption = query.trim()
    ? options[0]?.label
    : options.find(({ label }) => !assignmentIds.has(label.id))?.label;
  const defaultKey = defaultOption
    ? LABEL_OPTION_PREFIX + defaultOption.id
    : options.length === 0 && showCreate && !createDisabled
      ? CREATE_OPTION
      : null;
  const focusedKey = selectedKey && keys.includes(selectedKey) ? selectedKey : defaultKey;
  const activeLabel = options.find(
    ({ label }) => LABEL_OPTION_PREFIX + label.id === focusedKey,
  )?.label;
  const optionId = (key: string) => listId + "-" + key;

  function clearSearch() {
    setQuery("");
    setSelectedKey(null);
    inputRef.current?.focus();
  }

  function choose(key: string) {
    if (key === CREATE_OPTION) {
      if (!showCreate || createDisabled) return;
      onCreate?.(name);
    } else {
      const option = options.find(({ label }) => LABEL_OPTION_PREFIX + label.id === key);
      if (!option) return;
      onToggle(option.label.id, !assignmentIds.has(option.label.id));
      if (mergePreview) return;
    }
    clearSearch();
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (composing.current || isTaskComposingKey(event)) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onEscape();
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();
      if (focusedKey) choose(focusedKey);
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const current = focusedKey ? keys.indexOf(focusedKey) : -1;
      const next =
        event.key === "ArrowDown"
          ? Math.min(current + 1, keys.length - 1)
          : current === -1
            ? keys.length - 1
            : Math.max(current - 1, 0);
      const key = keys[next];
      if (key) {
        setSelectedKey(key);
        document.getElementById(optionId(key))?.scrollIntoView?.({ block: "nearest" });
      }
    }
  }

  return (
    <>
      <div className="flex h-11 items-center gap-2 border-b border-line px-3.5">
        <input
          ref={inputRef}
          role="combobox"
          aria-label={prompt}
          aria-expanded="true"
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={focusedKey ? optionId(focusedKey) : undefined}
          aria-describedby={empty ? undefined : descriptionId}
          placeholder={prompt}
          className="min-w-0 flex-1 border-0 bg-transparent p-0 text-body-lg text-fg-on-popover outline-none placeholder:text-fg-subtle"
          value={query}
          onChange={(event) => {
            setQuery(event.currentTarget.value);
            setSelectedKey(null);
          }}
          onKeyDown={handleKeyDown}
          onCompositionStart={() => {
            composing.current = true;
          }}
          onCompositionEnd={() => {
            composing.current = false;
          }}
        />
        {query ? (
          <button
            type="button"
            aria-label="Clear search"
            onClick={clearSearch}
            className="grid size-5 cursor-pointer place-items-center rounded-capsule border-0 bg-fill-regular p-0 text-fg-muted outline-none focus-visible:ring-2 focus-visible:ring-line-focus"
          >
            <X aria-hidden="true" className="size-2.5" />
          </button>
        ) : !mergePreview ? (
          <Kbd aria-hidden="true">L</Kbd>
        ) : null}
      </div>
      <div
        id={listId}
        role="listbox"
        aria-label="Task labels"
        aria-multiselectable={!mergePreview}
        className={cn(
          "max-h-84 overflow-y-auto",
          !empty && "p-1",
          mergePreview && !query.trim() && "h-84",
        )}
      >
        {options.map(({ label, match, section, group }, index) => {
          const key = LABEL_OPTION_PREFIX + label.id;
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
                  className="flex justify-between px-2.5 pt-2 pb-1 text-label text-fg-subtle"
                >
                  <span className="font-semibold">
                    {section === "Group" ? group?.name : section}
                  </span>
                  {section === "Group" && single && <span>One per Task</span>}
                </div>
              )}
              <button
                type="button"
                role="option"
                tabIndex={-1}
                id={optionId(key)}
                aria-selected={mergePreview ? undefined : checked}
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
                  ROW_CLASS,
                  "cursor-pointer hover:bg-fill-hover",
                  focusedKey === key && (mergePreview ? "bg-fill-selected" : "bg-fill-hover"),
                )}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => choose(key)}
              >
                {!mergePreview && (
                  <span
                    aria-hidden="true"
                    className={cn(
                      "grid size-4 flex-none place-items-center border border-line-control",
                      single ? "rounded-capsule" : "rounded-inner",
                      checked && "border-fill-primary bg-fill-primary text-fg-on-primary",
                    )}
                  >
                    {checked &&
                      (single ? (
                        <span className="size-1.5 rounded-capsule bg-surface-popover" />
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
                    {descriptionMatch(label.description, name)}
                  </span>
                )}
                {trail && (
                  <span
                    className={cn(
                      "ml-auto min-w-0 truncate text-label text-fg-subtle",
                      match === "group" && "text-accent",
                    )}
                  >
                    {trail}
                  </span>
                )}
              </button>
            </Fragment>
          );
        })}
        {showCreate && (
          <button
            type="button"
            role="option"
            tabIndex={-1}
            id={optionId(CREATE_OPTION)}
            aria-selected={false}
            aria-disabled={createDisabled}
            aria-describedby={createDisabled ? listId + "-limit" : undefined}
            className={cn(
              ROW_CLASS,
              createDisabled ? "text-fg-subtle" : "cursor-pointer hover:bg-fill-hover",
              focusedKey === CREATE_OPTION && "bg-fill-hover",
            )}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => choose(CREATE_OPTION)}
          >
            <Plus aria-hidden="true" className="size-4 flex-none" />
            <TaskLabelDot color={leastUsedTaskLabelColor(labels)} />
            <span className="truncate">{'Create "' + name + '"'}</span>
          </button>
        )}
      </div>
      {showCreate && createDisabled && (
        <p id={listId + "-limit"} className="m-0 px-3.5 pb-2 text-label text-fg-muted">
          {atCapacity
            ? WORKSPACE_TASK_LABEL_LIMIT_MESSAGE
            : "A label name can have up to 50 characters."}
        </p>
      )}
      {empty && (
        <div className="flex flex-col items-start gap-3 px-3.5 py-4 text-label text-fg-muted">
          <div className="flex flex-col gap-1">
            <p className="m-0 text-body font-semibold text-fg-on-popover">No labels yet</p>
            <p className="m-0 leading-4.5">
              Type a name to create one, or start with a Type group. A Task can have one of these.
            </p>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {STARTER_TASK_LABELS.map(({ name, color }) => (
              <span
                key={name}
                className="inline-flex h-6 items-center gap-1.5 rounded-capsule px-2.5 ring-1 ring-line-control"
              >
                <TaskLabelDot color={color} />
                {name}
              </span>
            ))}
          </div>
          <Button
            type="button"
            size="small"
            variant="accent"
            className="h-7.5 rounded-capsule px-3.5"
            onClick={() => {
              onAddStarterLabels?.();
              inputRef.current?.focus();
            }}
          >
            Add starter labels
          </Button>
        </div>
      )}
      {!empty && (
        <div
          id={descriptionId}
          className="flex h-12 flex-none items-center border-t border-line px-3.5 text-label leading-4 text-fg-muted"
        >
          <span className="line-clamp-2">
            {mergePreview && activeLabel && (
              <span className="text-fg-on-popover">
                {`${mergePreview.taskCount} ${mergePreview.taskCount === 1 ? "Task" : "Tasks"} with ${mergePreview.name} will show ${activeLabel.name}. `}
              </span>
            )}
            {activeLabel?.description || (mergePreview && activeLabel ? "No description" : null)}
          </span>
        </div>
      )}
      {!mergePreview && manageLabels && (
        <div className="border-t border-line px-2 py-1">
          <button
            type="button"
            className={cn(
              ROW_CLASS,
              "cursor-pointer text-fg-muted hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus",
            )}
            onClick={() => {
              onEscape();
              manageLabels();
            }}
          >
            <Tag aria-hidden="true" className="size-4 flex-none" />
            Manage labels…
          </button>
        </div>
      )}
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
