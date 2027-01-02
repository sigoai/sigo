import { useWorkspaceDocuments } from "@sigo/documents/headless";
import { createTaskInputSchema, type TaskRow } from "@sigo/tasks/contract";
import { useWorkspaceTaskStatuses } from "@sigo/tasks/headless";
import { projectEvidenceCollectionDescriptor } from "@sigo/workspaces/client";
import {
  ADD_OUTCOME_MUTATION,
  UPDATE_OUTCOME_MUTATION,
  addOutcomeInputSchema,
} from "@sigo/workspaces/contract";
import { useWorkspaceSyncCollection } from "@sigo/workspaces/headless";
import { Circle, CircleCheck, Plus } from "lucide-react";
import { useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";

import { Button, cn } from "../../../ui/index.ts";
import { assigneeName } from "../../tasks/task-detail-helpers.ts";
import { TaskAssigneeAvatar, TaskStatusGlyph } from "../../tasks/task-glyphs.tsx";
import { isTaskComposingKey } from "../../tasks/task-undo-stack.ts";
import { useWorkspaceTasksSession } from "../../tasks/workspace-tasks-sync-context.tsx";
import type { ProjectDetailSlotProps } from "./project-detail-slot-props.ts";
import { EvidenceDialog, EvidenceRows } from "./project-evidence.tsx";
import { projectGroups, type ProjectTask } from "./project-outcome-groups.ts";
import { OutcomeMenu, ProjectTaskMenu } from "./project-outcome-menu.tsx";
import { ProjectDraft } from "./project-text-field.tsx";
import type { useProjectOutcomes } from "./use-project-outcomes.ts";

type Draft = { kind: "add" } | { kind: "edit" | "task" | "evidence"; id: string };
const unsorted = "Not sorted yet";

export function outcomeRow(id: string) {
  return "outcome:" + id;
}

function taskRow(id: string) {
  return "task:" + id;
}
const rowClass =
  "flex min-h-8 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-inner text-left focus-visible:ring-2 focus-visible:ring-line-focus";

function TaskLine({
  row,
  open,
  quiet,
  tabIndex,
  outcomes,
}: {
  row: ProjectTask;
  open: (task: TaskRow, source: HTMLElement) => void;
  quiet: boolean;
  tabIndex: number;
  outcomes: ProjectDetailSlotProps["metrics"]["outcomes"];
}) {
  const { canMutate, members } = useWorkspaceTasksSession();
  const { task, status, depth } = row;
  const trigger = useRef<HTMLButtonElement>(null);
  const name = assigneeName(
    task.assignee,
    new Map(members.map((member) => [member.accountId, member.name])),
  );
  return (
    <div className="group flex min-w-0 items-center gap-1 rounded-inner hover:bg-fill-faint">
      <button
        type="button"
        ref={trigger}
        data-project-row={taskRow(task.id)}
        tabIndex={tabIndex}
        className={cn(
          rowClass,
          "text-body-lg",
          status?.category === "started" ? "text-fg" : "text-fg-muted",
        )}
        onClick={(event) => open(task, event.currentTarget)}
      >
        {depth > 0 && <span className="w-2 shrink-0" aria-hidden="true" />}
        <TaskStatusGlyph status={status} size="sm" />
        <span className="min-w-0 flex-1 truncate">{task.title}</span>
      </button>
      {!quiet && (
        <span className="flex shrink-0 items-center gap-2.5 text-label text-fg-muted">
          {name || task.work || status?.category === "started" ? status?.name : "Unassigned"}
          {name && <TaskAssigneeAvatar name={name} size="sm" />}
        </span>
      )}
      {canMutate && (
        <ProjectTaskMenu
          task={task}
          outcomes={outcomes}
          open={() => {
            if (trigger.current) open(task, trigger.current);
          }}
        />
      )}
    </div>
  );
}

function isWaiting({ task, status }: ProjectTask) {
  return !task.work && (status?.category === "unstarted" || status?.category === "backlog");
}

export function ProjectOutcomes({
  projectId,
  metrics,
  actions,
  openTask,
  quiet,
}: {
  projectId: string;
  metrics: ProjectDetailSlotProps["metrics"];
  actions: ReturnType<typeof useProjectOutcomes>;
  openTask: (task: TaskRow, trigger: HTMLElement) => void;
  quiet: boolean;
}) {
  const { canMutate, session, createTask, showInfoToast } = useWorkspaceTasksSession();
  const { items: statuses } = useWorkspaceTaskStatuses(session);
  const { outcomes, tasks } = metrics;
  const { items: evidence } = useWorkspaceSyncCollection(
    session,
    projectEvidenceCollectionDescriptor,
  );
  const { items: documents } = useWorkspaceDocuments(session);
  const activeDocuments = new Map(
    documents.filter((row) => row.deletedAt === null).map((row) => [row.id, row]),
  );
  const [active, setActive] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const [showWaiting, setShowWaiting] = useState<ReadonlySet<string>>(new Set());
  const [draft, setDraft] = useState<Draft | null>(null);
  const rows = useRef<HTMLDivElement>(null);
  const add = useRef<HTMLButtonElement>(null);
  const focusReturn = useRef<string | null>(null);
  const groups = projectGroups(outcomes, tasks, statuses).map((group) => {
    const id = group.outcome?.id ?? unsorted;
    const folded = collapsed.has(id);
    const waiting = group.open.length > 5 && group.outcome ? group.open.filter(isWaiting) : [];
    const hideWaiting = waiting.length > 0 && !showWaiting.has(id);
    const visible = folded ? [] : group.open.filter((row) => !hideWaiting || !isWaiting(row));
    return { group, id, folded, waiting, hideWaiting, visible };
  });
  const activeGroup = groups.find(
    (item) =>
      outcomeRow(item.id) === active ||
      item.group.open.some((row) => taskRow(row.task.id) === active),
  );
  const activeId = activeGroup?.visible.some((row) => taskRow(row.task.id) === active)
    ? active
    : outcomeRow(activeGroup?.id ?? groups[0]?.id ?? unsorted);
  const tabIndex = (id: string) => (id === activeId ? 0 : -1);

  function focusRow(id: string) {
    const buttons = rows.current?.querySelectorAll<HTMLButtonElement>("[data-project-row]");
    const button = Array.from(buttons ?? []).find((row) => row.dataset.projectRow === id);
    (button ?? add.current)?.focus();
  }

  useLayoutEffect(() => {
    if (draft || focusReturn.current === null) return;
    const id = focusReturn.current;
    focusReturn.current = null;
    if (id) focusRow(id);
    else add.current?.focus();
  }, [draft]);

  function finishDraft(id = "") {
    focusReturn.current = id;
    setDraft(null);
  }

  function saveOutcome(value: string, onQueued: () => void, id?: string) {
    const input = { projectId, id: id ?? crypto.randomUUID(), sentence: value };
    if (!addOutcomeInputSchema.safeParse(input).success) {
      showInfoToast("Enter an outcome of up to 300 characters.");
      return;
    }
    return actions.send(
      {
        type: id ? UPDATE_OUTCOME_MUTATION : ADD_OUTCOME_MUTATION,
        input,
      },
      () => {
        onQueued();
        finishDraft(outcomeRow(input.id));
      },
    )?.confirmed;
  }

  function saveTask(title: string, outcomeId: string, onQueued: () => void) {
    const input = { id: crypto.randomUUID(), projectId, outcomeId, title };
    if (!createTaskInputSchema.safeParse(input).success) {
      showInfoToast("Enter a valid Task title.");
      return;
    }
    return createTask({
      ...input,
      onQueued: () => {
        onQueued();
        finishDraft(taskRow(input.id));
      },
    }).confirmed;
  }

  function setFold(id: string, folded: boolean) {
    const next = new Set(collapsed);
    if (folded) next.add(id);
    else next.delete(id);
    setCollapsed(next);
  }

  function setWaiting(id: string, visible: boolean) {
    const next = new Set(showWaiting);
    if (visible) next.add(id);
    else next.delete(id);
    setShowWaiting(next);
    focusRow(outcomeRow(id));
  }

  function onKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (isTaskComposingKey(event) || !(event.target instanceof HTMLButtonElement)) return;
    const current = event.target;
    const id = current.dataset.projectRow;
    if (!id) return;
    if (event.key === "ArrowUp" || event.key === "ArrowDown") {
      const buttons = Array.from(
        event.currentTarget.querySelectorAll<HTMLButtonElement>("[data-project-row]"),
      );
      buttons[buttons.indexOf(current) + (event.key === "ArrowDown" ? 1 : -1)]?.focus();
    } else if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      const groupId = current.closest<HTMLElement>("[data-project-group]")?.dataset.projectGroup;
      const group = groups.find((item) => item.id === groupId);
      if (!group) return;
      const expand = event.key === "ArrowRight";
      if (!group.folded && group.waiting.length && group.hideWaiting === expand) {
        setWaiting(group.id, expand);
      } else {
        setFold(group.id, !expand);
        focusRow(outcomeRow(group.id));
      }
    } else if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
      const menu = current
        .closest(".group")
        ?.querySelector<HTMLButtonElement>("[data-project-menu]");
      menu?.focus();
      menu?.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Enter" }));
    } else return;
    event.preventDefault();
  }

  return (
    <div
      ref={rows}
      role="group"
      aria-label="Outcomes and Tasks"
      className="flex flex-col gap-3"
      onKeyDown={onKeyDown}
      onFocusCapture={(event) => {
        if (event.target instanceof HTMLElement && event.target.dataset.projectRow)
          setActive(event.target.dataset.projectRow);
      }}
    >
      {groups.map(({ group, id, folded, waiting, hideWaiting, visible }) => {
        const { outcome, finished } = group;
        const met = outcome?.metAt != null;
        const editing = canMutate && draft?.kind === "edit" && draft.id === id;
        const addingTask = canMutate && draft?.kind === "task" && draft.id === id;
        const addTask = () => {
          setFold(id, false);
          setDraft({ kind: "task", id });
        };
        return (
          <section
            key={id}
            aria-label={outcome?.sentence ?? unsorted}
            data-project-group={id}
            className="relative min-w-0 pl-8"
          >
            {outcome && (
              <span
                className="absolute top-1.5 left-0 grid size-5 place-items-center"
                aria-hidden="true"
              >
                {met ? (
                  <CircleCheck className="size-5 text-status-done" />
                ) : (
                  <Circle className="size-5 text-line-control" />
                )}
              </span>
            )}
            {editing && outcome ? (
              <ProjectDraft
                label="Outcome"
                initial={outcome.sentence}
                onSave={(value, queued) => saveOutcome(value, queued, id)}
                onCancel={() => finishDraft(outcomeRow(id))}
              />
            ) : (
              <div className="group flex items-start gap-1">
                <h2 className="m-0 min-w-0 flex-1">
                  <button
                    type="button"
                    data-project-row={outcomeRow(id)}
                    tabIndex={tabIndex(outcomeRow(id))}
                    aria-expanded={!folded}
                    onClick={() => setFold(id, !folded)}
                    className={cn(rowClass, "w-full text-title leading-6 font-semibold")}
                  >
                    <span className="min-w-0 flex-1 wrap-anywhere">
                      {outcome?.sentence ?? unsorted}
                    </span>
                    {met && <span className="text-label font-normal text-fg-muted">Met</span>}
                  </button>
                </h2>
                {canMutate && outcome && (
                  <OutcomeMenu
                    outcome={outcome}
                    outcomes={outcomes}
                    actions={actions}
                    edit={() => setDraft({ kind: "edit", id })}
                    addTask={addTask}
                    addEvidence={() => {
                      setFold(id, false);
                      setDraft({ kind: "evidence", id });
                    }}
                  />
                )}
              </div>
            )}
            {canMutate && outcome && draft?.kind === "evidence" && draft.id === id && (
              <EvidenceDialog
                outcome={outcome}
                documents={activeDocuments}
                close={() => finishDraft(outcomeRow(id))}
              />
            )}
            {!folded && (
              <>
                {outcome?.note && (
                  <p className="m-0 text-body-lg wrap-anywhere text-fg-muted">{outcome.note}</p>
                )}
                {outcome && (
                  <EvidenceRows
                    rows={evidence.filter(
                      (row) => row.projectId === projectId && row.outcomeId === id,
                    )}
                    documents={activeDocuments}
                    deliveries={group.deliveries}
                    openTask={openTask}
                  />
                )}
                {visible.map((row) => (
                  <TaskLine
                    key={row.task.id}
                    row={row}
                    outcomes={outcomes}
                    quiet={quiet}
                    tabIndex={tabIndex(taskRow(row.task.id))}
                    open={openTask}
                  />
                ))}
                {waiting.length > 0 && (
                  <Button
                    variant="ghost"
                    size="small"
                    tabIndex={-1}
                    aria-expanded={!hideWaiting}
                    onClick={() => setWaiting(id, hideWaiting)}
                  >
                    {hideWaiting ? `${String(waiting.length)} more wait` : "Hide waiting Tasks"}
                  </Button>
                )}
                {finished > 0 && (
                  <span className="block text-label text-fg-muted">
                    {String(finished)} finished
                  </span>
                )}
                {addingTask ? (
                  <ProjectDraft
                    label="Task title"
                    onSave={(value, queued) => saveTask(value, id, queued)}
                    onCancel={() => finishDraft(outcomeRow(id))}
                  />
                ) : (
                  canMutate &&
                  outcome && (
                    <Button
                      size="small"
                      variant="ghost"
                      tabIndex={-1}
                      onClick={addTask}
                      className="h-8 gap-3 px-0 text-body-lg font-normal text-fg-muted"
                    >
                      <Plus aria-hidden="true" className="size-3.5" /> Add Task
                    </Button>
                  )
                )}
              </>
            )}
          </section>
        );
      })}
      {canMutate &&
        (draft?.kind === "add" ? (
          <div className="relative pl-8">
            <Circle
              aria-hidden="true"
              className="absolute top-2 left-0 size-5 text-line-control"
              strokeDasharray="4 4"
            />
            <ProjectDraft label="Outcome" onSave={saveOutcome} onCancel={() => finishDraft()} />
          </div>
        ) : (
          <Button
            size="small"
            variant="ghost"
            ref={add}
            onClick={() => setDraft({ kind: "add" })}
            className="h-8 justify-start gap-3 self-start px-0 text-body-lg font-normal text-fg-muted"
          >
            <Plus aria-hidden="true" className="size-3.5" /> Add outcome
          </Button>
        ))}
    </div>
  );
}
