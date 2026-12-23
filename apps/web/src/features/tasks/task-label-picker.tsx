import {
  WORKSPACE_TASK_LABEL_LIMIT_MESSAGE,
  compareGroupedTaskLabels,
  isCanonicalTaskLabel,
  STARTER_TASK_LABELS,
  leastUsedTaskLabelColor,
  type TaskLabelGroupRow,
  type TaskLabelRow,
} from "@sigo/tasks/contract";
import { Plus, RotateCcw, Tag, X } from "lucide-react";
import { useId, useRef, useState, type KeyboardEvent, type RefObject } from "react";

import { Button, Kbd, cn } from "../../ui/index.ts";
import { TaskLabelDot } from "./task-label-chip.tsx";

import "../../ui/styles/task-label-picker.css";
import { taskLabelPickerOptions } from "./task-label-picker-options.ts";
import {
  TaskLabelPickerRows,
  taskLabelPickerRowClass,
  labelPickerOptionKey,
} from "./task-label-picker-rows.tsx";
import { isTaskComposingKey } from "./task-undo-stack.ts";
import { useOptionalWorkspaceTasksSession } from "./workspace-tasks-sync-context.tsx";

const CREATE_OPTION = "create";
const archiveDate = new Intl.DateTimeFormat("en", { month: "short", day: "numeric" });

export interface TaskLabelPickerSelection {
  readonly counts: ReadonlyMap<string, number>;
  readonly total: number;
}

export function TaskLabelPicker({
  labels,
  groups,
  assigned,
  onAddStarterLabels,
  inputRef,
  getSuggestions,
  getRecent,
  mergePreview,
  selection,
  onToggle,
  onCreate,
  onRestore,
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
  readonly selection?: TaskLabelPickerSelection | undefined;
  readonly onRestore?: ((label: TaskLabelRow) => void) | undefined;
  readonly mergePreview?: { readonly name: string; readonly taskCount: number };
  readonly onEscape: () => void;
}) {
  const prompt = mergePreview ? `Merge ${mergePreview.name} into…` : "Search or create a label";
  const manageLabels = useOptionalWorkspaceTasksSession()?.onManageLabels;
  const listId = useId();
  const descriptionId = useId();
  const [openingCoverage] = useState(() => selection?.counts);
  const [openingAssignments] = useState(
    () => new Set(openingCoverage?.keys() ?? assigned.map(({ id }) => id)),
  );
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
    archivedMatch,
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
    openingCoverage,
  );
  const restore = onRestore ? archivedMatch : undefined;
  const showCreate = !mergePreview && (canCreate || !!restore);
  const assignmentIds = new Set(assigned.map(({ id }) => id));
  const createDisabled = !restore && (atCapacity || invalidName);
  const empty = !mergePreview && !query && !labels.some(isCanonicalTaskLabel);
  const keys = options.map(({ label }) => labelPickerOptionKey(label.id));
  if (showCreate && !createDisabled) keys.push(CREATE_OPTION);
  const defaultOption = query.trim()
    ? options[0]?.label
    : options.find(({ label }) => !assignmentIds.has(label.id))?.label;
  const defaultKey = defaultOption
    ? labelPickerOptionKey(defaultOption.id)
    : options.length === 0 && showCreate && !createDisabled
      ? CREATE_OPTION
      : null;
  const focusedKey = selectedKey && keys.includes(selectedKey) ? selectedKey : defaultKey;
  const activeLabel =
    focusedKey === CREATE_OPTION
      ? restore
      : options.find(({ label }) => labelPickerOptionKey(label.id) === focusedKey)?.label;
  const optionId = (key: string) => listId + "-" + key;

  function clearSearch() {
    setQuery("");
    setSelectedKey(null);
    inputRef.current?.focus();
  }

  function choose(key: string) {
    if (key === CREATE_OPTION) {
      if (!showCreate || createDisabled) return;
      if (restore) onRestore?.(restore);
      else onCreate?.(name);
    } else {
      const option = options.find(({ label }) => labelPickerOptionKey(label.id) === key);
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
      <div className="task-label-picker-field flex items-center border-b border-line">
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
          className="min-w-0 flex-1 border-0 bg-transparent p-0 text-body-lg text-fg-on-popover caret-accent outline-none placeholder:text-fg-subtle"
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
            className="task-label-picker-key grid cursor-pointer place-items-center rounded-capsule border-0 bg-fill-regular p-0 text-fg-muted outline-none focus-visible:ring-2 focus-visible:ring-line-focus"
          >
            <X aria-hidden="true" className="size-2.5" />
          </button>
        ) : !mergePreview ? (
          <Kbd aria-hidden="true" className="task-label-picker-key">
            L
          </Kbd>
        ) : null}
      </div>
      <div
        id={listId}
        role="listbox"
        aria-label="Task labels"
        aria-multiselectable={!mergePreview}
        className={cn(
          "task-label-picker-list",
          !empty && "task-label-picker-list-inset",
          (mergePreview || (selection && !empty)) &&
            !query.trim() &&
            "task-label-picker-list-preview",
        )}
      >
        <TaskLabelPickerRows
          options={options}
          assigned={assigned}
          assignmentIds={assignmentIds}
          merge={!!mergePreview}
          selection={selection}
          focusedKey={focusedKey}
          optionId={optionId}
          queryName={name}
          onChoose={choose}
        />
        {showCreate && options.length > 0 && (
          <div aria-hidden="true" className="task-label-picker-divider bg-line-overlay" />
        )}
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
              taskLabelPickerRowClass,
              createDisabled ? "text-fg-subtle" : "cursor-pointer hover:bg-fill-hover",
              focusedKey === CREATE_OPTION && "bg-fill-hover",
            )}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => choose(CREATE_OPTION)}
          >
            {restore ? (
              <RotateCcw aria-hidden="true" className="size-4 flex-none" />
            ) : (
              <Plus aria-hidden="true" className="size-4 flex-none" />
            )}
            <TaskLabelDot
              color={restore?.color ?? leastUsedTaskLabelColor(labels)}
              archived={!!restore}
            />
            <span className="truncate">{`${restore ? "Restore" : "Create"} "${restore?.name ?? name}"`}</span>
            {restore?.archivedAt != null && (
              <span className="ml-auto truncate text-label text-fg-subtle">
                Archived {archiveDate.format(restore.archivedAt)}
              </span>
            )}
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
        <div className="task-label-picker-empty flex flex-col items-start text-label text-fg-muted">
          <div className="task-label-picker-empty-copy flex flex-col">
            <p className="m-0 text-body font-semibold text-fg-on-popover">No labels yet</p>
            <p className="task-label-picker-empty-copy m-0">
              Type a name to create one, or start with a Type group. A Task can have one of these.
            </p>
          </div>
          <div className="task-label-picker-starters flex flex-wrap">
            {STARTER_TASK_LABELS.map(({ name, color }) => (
              <span
                key={name}
                className="task-label-picker-starter inline-flex items-center rounded-capsule ring-1 ring-line-control"
              >
                <TaskLabelDot color={color} />
                {name}
              </span>
            ))}
          </div>
          <Button
            type="button"
            size="small"
            variant="primary"
            className="task-label-picker-add-starter rounded-capsule"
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
          className="task-label-picker-description flex flex-none items-center border-t border-line text-label text-fg-muted"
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
        <div className="task-label-picker-footer border-t border-line">
          <button
            type="button"
            className={cn(
              taskLabelPickerRowClass,
              "task-label-picker-footer-row cursor-pointer text-fg-muted hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus",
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
