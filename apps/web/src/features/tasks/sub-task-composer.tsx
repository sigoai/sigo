import { assigneeAccountId, memberAssignee } from "@sigo/tasks/contract";
import {
  MAX_CREATE_TASK_BATCH_SIZE,
  findTaskStatusByRole,
  resolveTaskStatus,
  taskTitleSchema,
  type TaskStatusRow,
} from "@sigo/tasks/contract";
import type { WorkspaceMember } from "@sigo/workspaces/contract";
import { Maximize2 } from "lucide-react";
import { useEffect, useRef, useState, type ClipboardEvent, type KeyboardEvent } from "react";

import { Button } from "../../ui/index.ts";
import { SubTaskPastePreview } from "./sub-task-paste-preview.tsx";
import {
  parseSubTaskPaste,
  selectPastedSubTasks,
  type SelectedPastedSubTask,
} from "./sub-task-paste.ts";
import type { NewTaskDraft } from "./task-draft-storage.ts";
import { TaskStatusGlyph } from "./task-glyphs.tsx";
import { TaskAssigneePicker, TaskPriorityPicker } from "./task-pickers.tsx";
import { isAppleTaskKeyboard, isTaskComposingKey } from "./task-undo-stack.ts";
import type { NewTaskSubmit } from "./use-task-submission.ts";
import { useTaskSubmission } from "./use-task-submission.ts";

export function SubTaskComposer({
  readInitialDraft,
  statuses,
  members,
  onDraftChange,
  onCreate,
  onCreated,
  onCreateBatch,
  onClose,
  onExpand,
}: {
  readonly readInitialDraft: () => NewTaskDraft;
  readonly statuses: readonly TaskStatusRow[];
  readonly members: readonly WorkspaceMember[];
  readonly onDraftChange: (draft: NewTaskDraft) => void;
  readonly onCreate: NewTaskSubmit;
  readonly onCreated: () => void;
  readonly onCreateBatch: (rows: readonly SelectedPastedSubTask[], draft: NewTaskDraft) => void;
  readonly onClose: () => void;
  readonly onExpand: (draft: NewTaskDraft) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const composingRef = useRef(false);
  const [draft, setDraft] = useState(readInitialDraft);
  const title = draft.title.trim();
  const { submit, saving, failed } = useTaskSubmission(onCreate);
  const [paste, setPaste] = useState<{
    text: string;
    overrides: ReadonlyMap<number, boolean>;
  } | null>(null);
  const rows = paste ? parseSubTaskPaste(paste.text) : [];
  const selected = new Set(
    rows.flatMap(({ checkedOff }, index) =>
      (paste?.overrides.get(index) ?? !checkedOff) ? [index] : [],
    ),
  );
  const invalidTitle = rows.some(
    (row, index) => selected.has(index) && !taskTitleSchema.safeParse(row.title).success,
  );
  const canCreateBatch =
    selected.size > 0 && rows.length <= MAX_CREATE_TASK_BATCH_SIZE && !invalidTitle;

  function editPaste(text: string) {
    setPaste({ text, overrides: new Map() });
  }

  function handlePaste(event: ClipboardEvent<HTMLInputElement>) {
    const text = event.clipboardData.getData("text/plain");
    if (composingRef.current || !/[\r\n]/u.test(text.trim())) return;
    event.preventDefault();
    editPaste(text);
  }

  function submitPaste() {
    if (!canCreateBatch) return;
    onCreateBatch(selectPastedSubTasks(rows, selected), draft);
    onClose();
  }

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  function updateDraft(patch: Partial<NewTaskDraft>) {
    const next = { ...draft, ...patch };
    setDraft(next);
    onDraftChange(next);
  }

  function submitDraft(close: boolean) {
    if (title.length === 0 || composingRef.current) return;
    submit(
      {
        title,
        description: draft.description,
        statusId: draft.statusId,
        priority: draft.priority,
        assignee: draft.assignee,
        dueDate: draft.dueDate,
        ...(draft.labelIds?.length && { labelIds: draft.labelIds }),
      },
      () => finishSubmit(close),
    );
  }

  function finishSubmit(close: boolean) {
    onCreated();
    if (close) {
      onClose();
    } else {
      setDraft({
        ...draft,
        title: "",
        description: "",
        statusId: findTaskStatusByRole(statuses, "new_task")?.id ?? draft.statusId,
        dueDate: null,
      });
      inputRef.current?.focus();
    }
  }

  function handleInputKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (composingRef.current || isTaskComposingKey(event)) return;
    if (event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();
      submitDraft(event.metaKey || event.ctrlKey);
    }
  }

  return (
    <div
      role="group"
      aria-label="Sub-task composer"
      aria-busy={saving}
      inert={saving}
      onKeyDown={(event) => {
        if (
          paste &&
          event.key === "Enter" &&
          !event.defaultPrevented &&
          !isTaskComposingKey(event) &&
          event.target instanceof HTMLInputElement &&
          event.currentTarget.contains(event.target)
        ) {
          event.preventDefault();
          event.stopPropagation();
          submitPaste();
        } else if (
          event.key === "Escape" &&
          !event.defaultPrevented &&
          !composingRef.current &&
          !isTaskComposingKey(event) &&
          event.target instanceof Node &&
          event.currentTarget.contains(event.target)
        ) {
          event.preventDefault();
          event.stopPropagation();
          onClose();
        }
      }}
      className="mt-2 flex flex-col gap-2 rounded-panel border border-line-control bg-surface-card p-2.5"
    >
      {failed && (
        <span role="alert" className="text-label text-danger">
          Could not save the description. Try again.
        </span>
      )}
      {paste ? (
        <>
          <SubTaskPastePreview
            text={paste.text}
            rows={rows}
            selected={selected}
            onEdit={editPaste}
            onSelect={(index, checked) =>
              setPaste({
                ...paste,
                overrides: new Map(paste.overrides).set(index, checked),
              })
            }
          />
          {invalidTitle && rows.length <= MAX_CREATE_TASK_BATCH_SIZE && (
            <span role="alert" className="text-label text-danger">
              A selected title exceeds 500 characters. Clear that selection to continue.
            </span>
          )}
        </>
      ) : (
        <div className="flex min-w-0 items-center gap-2">
          <TaskStatusGlyph
            status={resolveTaskStatus(
              draft.statusId,
              new Map(statuses.map((status) => [status.id, status])),
            )}
            statuses={statuses}
          />
          <input
            ref={inputRef}
            type="text"
            aria-label="Sub-task title"
            placeholder="Sub-task title, or paste a list"
            onPaste={handlePaste}
            maxLength={500}
            value={draft.title}
            onChange={(event) => updateDraft({ title: event.target.value })}
            onCompositionStart={() => {
              composingRef.current = true;
            }}
            onCompositionEnd={() => {
              composingRef.current = false;
            }}
            onKeyDown={handleInputKeyDown}
            className="h-7 min-w-0 flex-1 border-0 bg-transparent p-0 text-body text-fg outline-none placeholder:text-fg-subtle"
          />
          <Button
            variant="ghost"
            size="small"
            iconOnly
            aria-label="Expand to New Task"
            onClick={() => onExpand(draft)}
          >
            <Maximize2 aria-hidden="true" className="size-3.5" />
          </Button>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-1.5">
        <TaskPriorityPicker
          value={draft.priority}
          onChange={(priority) => updateDraft({ priority })}
        />
        <TaskAssigneePicker
          value={assigneeAccountId(draft.assignee)}
          members={members}
          onChange={(accountId) => updateDraft({ assignee: memberAssignee(accountId) })}
        />
        <span className="flex-1" />
        {!paste && (
          <span className="hidden text-label text-fg-muted lg:inline">
            <kbd className="font-sans">{isAppleTaskKeyboard ? "\u2318\u21b5" : "Ctrl\u21b5"}</kbd>{" "}
            Create and close
          </span>
        )}
        <Button variant="ghost" size="small" onClick={onClose}>
          Cancel
        </Button>
        <Button
          variant="primary"
          size="small"
          disabled={saving || (paste ? !canCreateBatch : !title)}
          onClick={paste ? submitPaste : () => submitDraft(false)}
        >
          {paste
            ? selected.size > 0 && rows.length <= MAX_CREATE_TASK_BATCH_SIZE
              ? `Create ${selected.size} sub-task${selected.size === 1 ? "" : "s"}`
              : "Create sub-tasks"
            : "Create"}{" "}
          <kbd aria-hidden={paste !== null} className="font-sans opacity-70">
            {"\u21b5"}
          </kbd>
        </Button>
      </div>
    </div>
  );
}
