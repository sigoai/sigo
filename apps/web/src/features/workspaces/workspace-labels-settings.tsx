import {
  createTaskLabelOptimistically,
  taskLabelGroupsCollectionDescriptor,
  taskLabelsCollectionDescriptor,
  tasksCollectionDescriptor,
  updateTaskLabelOptimistically,
} from "@sigo/tasks/client";
import {
  TASK_LABEL_GROUP_LIMIT,
  WORKSPACE_TASK_LABEL_LIMIT,
  WORKSPACE_TASK_LABEL_LIMIT_MESSAGE,
  compareTaskLabels,
  isCanonicalTaskLabel,
  leastUsedTaskLabelColor,
  resolveTaskLabels,
  taskLabelNameKey,
  type TaskLabelGroupRow,
  type TaskLabelRow,
  type UpdateTaskLabelInput,
} from "@sigo/tasks/contract";
import { uuidv7 } from "@sigo/workspaces/contract";
import {
  WorkspaceSyncMutationRejectedError,
  useWorkspaceSyncCollection,
} from "@sigo/workspaces/headless";
import { Plus, Search, X } from "lucide-react";
import { useMemo, useRef, useState } from "react";

import { Button, cn, Input } from "../../ui/index.ts";
import {
  isTaskComposingKey,
  isEditableShortcutTarget,
  TaskUndoToast,
  useOptionalWorkspaceTasksSession,
  type WorkspaceTasksContextValue,
} from "../tasks/index.ts";
import { WorkspaceLabelEditor, type LabelFields } from "./workspace-label-editor.tsx";
import {
  WorkspaceLabelGroupEditor,
  WorkspaceLabelGroupHeading,
  WorkspaceMoveLabelMenu,
  WorkspaceStarterLabelAction,
} from "./workspace-label-group-controls.tsx";
import {
  WorkspaceLabelGroupNotice,
  useWorkspaceLabelGroupNotice,
} from "./workspace-label-group-notice.tsx";
import { useWorkspaceLabelMerge } from "./workspace-label-merge.tsx";
import { ROW_GRID, WorkspaceLabelSettingsRow } from "./workspace-label-settings-row.tsx";

type Editor = {
  readonly initial: LabelFields;
  readonly label?: TaskLabelRow;
  readonly focusDescription: boolean;
};

export function WorkspaceLabelsSettings() {
  const sync = useOptionalWorkspaceTasksSession();
  if (!sync)
    return (
      <p role="status" className="text-body text-fg-muted">
        Loading labels…
      </p>
    );
  if (!sync.canMutate) return null;
  return <ConnectedWorkspaceLabels sync={sync} />;
}

function ConnectedWorkspaceLabels({ sync }: { readonly sync: WorkspaceTasksContextValue }) {
  const { session, workspace, currentAccountId, members } = sync;
  const { items: labels, isReady } = useWorkspaceSyncCollection(
    session,
    taskLabelsCollectionDescriptor,
  );
  const { items: groupRows, isReady: groupsReady } = useWorkspaceSyncCollection(
    session,
    taskLabelGroupsCollectionDescriptor,
  );
  const groups = [...groupRows].sort(compareTaskLabels);
  const groupsById = new Map(groups.map((group) => [group.id, group]));
  const { items: tasks } = useWorkspaceSyncCollection(session, tasksCollectionDescriptor);
  const [filter, setFilter] = useState("");
  const [editor, setEditor] = useState<Editor | null>(null);
  const [colorOpen, setColorOpen] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const sectionRef = useRef<HTMLElement>(null);
  const [groupEditor, setGroupEditor] = useState<{ group?: TaskLabelGroupRow; labelId?: string }>();

  const canonical = labels.filter(isCanonicalTaskLabel);
  const active = canonical.filter((label) => label.archivedAt === null);
  const query = filter.trim();
  const queryKey = taskLabelNameKey(query);
  const matching = active
    .filter(
      (label) =>
        label.nameKey.includes(queryKey) ||
        taskLabelNameKey(label.description).includes(queryKey) ||
        (label.groupId !== null && groupsById.get(label.groupId)?.nameKey.includes(queryKey)),
    )
    .sort(compareTaskLabels);
  const sections = groups.flatMap((group) => {
    const labels = matching.filter(({ groupId }) => groupId === group.id);
    return labels.length > 0 || !query ? [{ group, labels }] : [];
  });
  const ungrouped = matching.filter(({ groupId }) => groupId === null || !groupsById.has(groupId));
  const counts = useMemo(() => {
    const byId = new Map(labels.map((label) => [label.id, label]));
    const next = new Map<string, number>();
    for (const task of tasks) {
      if (task.deletedAt !== null) continue;
      for (const { id } of resolveTaskLabels(task.labelIds, byId))
        next.set(id, (next.get(id) ?? 0) + 1);
    }
    return next;
  }, [labels, tasks]);
  const mergeAction = useWorkspaceLabelMerge(session, counts);
  const memberNames = new Map(members.map(({ accountId, name }) => [accountId, name]));
  const atCapacity = canonical.length >= WORKSPACE_TASK_LABEL_LIMIT;

  function reportFailure(error: unknown) {
    setNotice(
      error instanceof WorkspaceSyncMutationRejectedError
        ? error.rejection.reason
        : "Could not save the label.",
    );
  }

  const { groupNotice, clearGroupNotice, runGroupEdit } = useWorkspaceLabelGroupNotice(
    session,
    currentAccountId,
    reportFailure,
    () => {
      setNotice("");
      mergeAction.dismiss();
    },
  );

  function update(input: UpdateTaskLabelInput) {
    setNotice("");
    void updateTaskLabelOptimistically(session, input, currentAccountId).catch(reportFailure);
  }

  function startCreate(name = "") {
    setEditor({
      initial: { name, description: "", color: leastUsedTaskLabelColor(canonical), groupId: null },
      focusDescription: false,
    });
  }

  function saveEditor(fields: LabelFields) {
    if (!editor) return;
    setEditor(null);
    setNotice("");
    const { label, initial } = editor;
    if (!label) {
      const { confirmed } = createTaskLabelOptimistically(session, {
        ...fields,
        actorAccountId: currentAccountId ?? undefined,
      });
      void confirmed.catch(reportFailure);
      return;
    }
    const labelEdit = {
      id: label.id,
      ...(fields.name !== initial.name && { name: fields.name }),
      ...(fields.description !== initial.description && { description: fields.description }),
      ...(fields.color !== initial.color && { color: fields.color }),
    };
    if (fields.groupId !== initial.groupId) {
      void runGroupEdit({ kind: "move", labelId: label.id, groupId: fields.groupId, labelEdit });
    } else if (Object.keys(labelEdit).length > 1) {
      update(labelEdit);
    }
  }

  function saveGroup(name: string, selection: TaskLabelGroupRow["selection"]) {
    if (!groupEditor) return;
    const { group, labelId } = groupEditor;
    setGroupEditor(undefined);
    if (group) {
      void runGroupEdit({ kind: "rename", id: group.id, name });
      return;
    }
    const id = uuidv7();
    void runGroupEdit({ kind: "create", id, name, selection }).then((result) => {
      if (result && labelId) void runGroupEdit({ kind: "move", labelId, groupId: id });
    });
  }

  function merge(source: TaskLabelRow, target: TaskLabelRow) {
    sectionRef.current?.focus();
    setEditor(null);
    setNotice("");
    clearGroupNotice();
    mergeAction.merge(source, target);
  }

  const groupForm = groupEditor && (
    <WorkspaceLabelGroupEditor
      key={groupEditor.group?.id ?? "new-group"}
      group={groupEditor.group}
      groups={groups}
      onCancel={() => setGroupEditor(undefined)}
      onSave={saveGroup}
    />
  );
  const editForm = editor && (
    <WorkspaceLabelEditor
      key={editor.label?.id ?? "create"}
      initial={editor.initial}
      creating={!editor.label}
      groups={groups}
      focusDescription={editor.focusDescription}
      findDuplicate={(name) =>
        canonical.find(
          (label) => label.id !== editor.label?.id && label.nameKey === taskLabelNameKey(name),
        )
      }
      onMerge={
        editor.label
          ? (target) => {
              if (editor.label) merge(editor.label, target);
            }
          : undefined
      }
      onCancel={() => setEditor(null)}
      onSave={saveEditor}
    />
  );

  if (!isReady || !groupsReady)
    return (
      <p role="status" className="text-body text-fg-muted">
        Loading labels…
      </p>
    );

  return (
    <section
      ref={sectionRef}
      tabIndex={-1}
      aria-label="Workspace labels"
      className="flex flex-col gap-1.5 outline-none"
      onKeyDown={(event) => {
        if (
          (!mergeAction.undo && !groupNotice?.operationId) ||
          event.defaultPrevented ||
          isTaskComposingKey(event)
        )
          return;
        if (!(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey) return;
        if (event.key.toLowerCase() !== "z" || isEditableShortcutTarget(event.target)) return;
        event.preventDefault();
        event.stopPropagation();
        if (mergeAction.undo) mergeAction.undo();
        else if (groupNotice?.operationId)
          void runGroupEdit({ kind: "undo", operationId: groupNotice.operationId });
      }}
    >
      <div className="flex items-center justify-end gap-2">
        <div className="relative max-w-44 min-w-0 flex-1">
          <Search
            aria-hidden="true"
            className="pointer-events-none absolute top-2 left-2.5 size-3.5 text-fg-subtle"
          />
          <Input
            type="search"
            aria-label="Filter labels"
            placeholder="Filter labels"
            value={filter}
            className="h-7 rounded-capsule bg-fill-regular pr-7 pl-8 text-label ring-0 [&::-webkit-search-cancel-button]:hidden"
            onChange={(event) => setFilter(event.currentTarget.value)}
          />
          {filter && (
            <Button
              type="button"
              variant="ghost"
              size="small"
              iconOnly
              aria-label="Clear filter"
              className="absolute top-1 right-1 size-5 rounded-capsule"
              onClick={() => setFilter("")}
            >
              <X aria-hidden="true" className="size-3" />
            </Button>
          )}
        </div>
        <Button
          type="button"
          variant="secondary"
          size="small"
          onClick={() => setGroupEditor({})}
          disabled={groups.length >= TASK_LABEL_GROUP_LIMIT}
        >
          New group
        </Button>
        <Button
          type="button"
          variant="accent"
          size="small"
          onClick={() => startCreate()}
          disabled={atCapacity}
        >
          <Plus aria-hidden="true" className="size-3" /> New label
        </Button>
      </div>
      {atCapacity && (
        <p className="m-0 text-label text-fg-muted">{WORKSPACE_TASK_LABEL_LIMIT_MESSAGE}</p>
      )}
      {editor && !editor.label && editForm}
      {groupEditor && !groupEditor.group && groupForm}
      {(matching.length > 0 || sections.length > 0) && (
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
                groupEditor?.group?.id === group.id ? (
                  groupForm
                ) : (
                  <WorkspaceLabelGroupHeading
                    group={group}
                    count={labels.length}
                    onRename={() => setGroupEditor({ group })}
                    onSelection={(selection) => {
                      void runGroupEdit({ kind: "selection", id: group.id, selection });
                    }}
                    onDelete={() => {
                      void runGroupEdit({ kind: "delete", id: group.id });
                    }}
                  />
                )
              ) : (
                groups.length > 0 && (
                  <h3 className="m-0 flex h-8 items-center gap-2 rounded-row bg-fill-faint px-3 text-body font-semibold">
                    Other labels{" "}
                    <span className="text-label font-normal text-fg-subtle tabular-nums">
                      {labels.length}
                    </span>
                  </h3>
                )
              )}
              <ul className="m-0 list-none p-0">
                {labels.map((label) => {
                  const count = counts.get(label.id) ?? 0;
                  const editorOpen = editor?.label?.id === label.id;
                  const editorFor = (focusDescription: boolean) =>
                    setEditor({ initial: label, label, focusDescription });
                  const author =
                    label.updatedBy === currentAccountId ? "You" : memberNames.get(label.updatedBy);
                  return (
                    <li key={label.id} aria-label={label.name}>
                      {editorOpen ? (
                        editForm
                      ) : (
                        <WorkspaceLabelSettingsRow
                          label={label}
                          workspaceId={workspace.id}
                          count={count}
                          author={author}
                          colorOpen={colorOpen === label.id}
                          onEdit={editorFor}
                          onColorOpen={(open) => setColorOpen(open ? label.id : null)}
                          onColor={(color) => update({ id: label.id, color })}
                          merge={{
                            labels: active,
                            groups: groupsById,
                            onSelect: (target) => merge(label, target),
                          }}
                          menuItems={
                            <WorkspaceMoveLabelMenu
                              groups={groups}
                              label={label}
                              onMove={(groupId) => {
                                void runGroupEdit({ kind: "move", labelId: label.id, groupId });
                              }}
                              onCreate={() => setGroupEditor({ labelId: label.id })}
                            />
                          }
                        />
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </>
      )}
      {!editor && !groupEditor && matching.length === 0 && (
        <div className="mt-32 flex flex-col items-center gap-3 text-center">
          {query && (
            <p className="m-0 text-body text-fg-muted">{`No active label matches "${query}".`}</p>
          )}

          {!query && canonical.length === 0 && (
            <WorkspaceStarterLabelAction
              onAdd={() => {
                void runGroupEdit({ kind: "starter" });
              }}
            />
          )}
          {query && (
            <Button
              type="button"
              variant="secondary"
              size="small"
              disabled={atCapacity}
              onClick={() => startCreate(query)}
            >
              {`Create "${query}"`}
            </Button>
          )}
        </div>
      )}
      {mergeAction.notice && (
        <TaskUndoToast
          notice={mergeAction.notice}
          onUndo={() => mergeAction.undo?.()}
          onDismiss={mergeAction.dismiss}
        />
      )}
      {groupNotice && (
        <WorkspaceLabelGroupNotice
          notice={groupNotice}
          onUndo={(operationId) => {
            void runGroupEdit({ kind: "undo", operationId });
          }}
          onDismiss={clearGroupNotice}
        />
      )}
      {notice && (
        <WorkspaceLabelGroupNotice
          notice={{ title: notice }}
          onUndo={() => undefined}
          onDismiss={() => setNotice("")}
        />
      )}
    </section>
  );
}
