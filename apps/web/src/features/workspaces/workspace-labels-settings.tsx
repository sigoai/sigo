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
import { useMemo, useRef, useState } from "react";

import {
  isTaskComposingKey,
  isEditableShortcutTarget,
  TaskUndoToast,
  useOptionalWorkspaceTasksSession,
  type WorkspaceTasksContextValue,
} from "../tasks/index.ts";
import {
  countWorkspaceLabels,
  WorkspaceActiveLabels,
  WorkspaceEmptyLabels,
} from "./workspace-active-labels.tsx";
import { WorkspaceLabelEditor, type LabelFields } from "./workspace-label-editor.tsx";
import {
  WorkspaceLabelGroupEditor,
  WorkspaceMoveLabelMenu,
} from "./workspace-label-group-controls.tsx";
import {
  WorkspaceLabelGroupNotice,
  useWorkspaceLabelGroupNotice,
} from "./workspace-label-group-notice.tsx";
import {
  LabelLifecycleTabs,
  PastWorkspaceLabels,
  useWorkspaceLabelLifecycle,
  WorkspaceLabelLifecycleItems,
  type LabelView,
} from "./workspace-label-lifecycle.tsx";
import { useWorkspaceLabelMerge } from "./workspace-label-merge.tsx";
import { WorkspaceLabelSettingsRow } from "./workspace-label-settings-row.tsx";
import { WorkspaceLabelSettingsToolbar } from "./workspace-label-settings-toolbar.tsx";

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
  const [view, setView] = useState<LabelView>("Active");
  const lifecycle = useWorkspaceLabelLifecycle(session);
  const [filter, setFilter] = useState("");
  const [editor, setEditor] = useState<Editor | null>(null);
  const [colorOpen, setColorOpen] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const sectionRef = useRef<HTMLElement>(null);
  const [groupEditor, setGroupEditor] = useState<{ group?: TaskLabelGroupRow; labelId?: string }>();

  const canonical = labels.filter(isCanonicalTaskLabel);
  const active = canonical.filter((label) => label.archivedAt === null);
  const archived = canonical.filter((label) => label.archivedAt !== null);
  const deleted = labels.filter((label) => label.mergedIntoId === null && label.deletedAt !== null);
  const query = filter.trim();
  const queryKey = taskLabelNameKey(query);
  function matchingLabels(rows: readonly TaskLabelRow[]) {
    return rows
      .filter(
        (label) =>
          label.nameKey.includes(queryKey) ||
          taskLabelNameKey(label.description).includes(queryKey) ||
          (label.groupId !== null && groupsById.get(label.groupId)?.nameKey.includes(queryKey)),
      )
      .sort(compareTaskLabels);
  }
  const matching = matchingLabels(active);
  const sections = groups.flatMap((group) => {
    const labels = matching.filter(({ groupId }) => groupId === group.id);
    return labels.length > 0 || !query ? [{ group, labels }] : [];
  });
  const ungrouped = matching.filter(({ groupId }) => groupId === null || !groupsById.has(groupId));
  // Keep the 10,000-Task usage count off the path for rename inputs and menu focus.
  const counts = useMemo(() => countWorkspaceLabels(labels, tasks), [labels, tasks]);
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
      lifecycle.clearNotice();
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
    lifecycle.clearNotice();
    mergeAction.merge(source, target);
  }

  function runLifecycle(kind: "archive" | "delete", label: TaskLabelRow, count: number) {
    sectionRef.current?.focus();
    mergeAction.dismiss();
    clearGroupNotice();
    setNotice("");
    lifecycle.edit(kind, label, count);
  }

  function renderLabel(label: TaskLabelRow) {
    const count = counts.get(label.id) ?? 0;
    const editorOpen = editor?.label?.id === label.id;
    const editorFor = (focusDescription: boolean) =>
      setEditor({ initial: label, label, focusDescription });
    const author = label.updatedBy === currentAccountId ? "You" : memberNames.get(label.updatedBy);
    return (
      <li key={label.id} aria-label={label.name}>
        {editorOpen ? (
          editForm
        ) : (
          <WorkspaceLabelSettingsRow
            label={label}
            address={workspace.address}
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
            lifecycleItems={
              <WorkspaceLabelLifecycleItems onSelect={(kind) => runLifecycle(kind, label, count)} />
            }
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
          (!lifecycle.notice?.undo && !mergeAction.undo && !groupNotice?.operationId) ||
          event.defaultPrevented ||
          isTaskComposingKey(event)
        )
          return;
        if (!(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey) return;
        if (event.key.toLowerCase() !== "z" || isEditableShortcutTarget(event.target)) return;
        event.preventDefault();
        event.stopPropagation();
        if (lifecycle.notice?.undo) lifecycle.notice.undo();
        else if (mergeAction.undo) mergeAction.undo();
        else if (groupNotice?.operationId)
          void runGroupEdit({ kind: "undo", operationId: groupNotice.operationId });
      }}
    >
      <WorkspaceLabelSettingsToolbar
        filter={filter}
        tabs={
          <LabelLifecycleTabs
            selected={view}
            counts={{ Active: active.length, Archived: archived.length, Deleted: deleted.length }}
            onSelect={(next) => {
              setView(next);
              setEditor(null);
              setGroupEditor(undefined);
              lifecycle.requestName(undefined);
            }}
          />
        }
        active={view === "Active"}
        onFilterChange={setFilter}
        canCreateGroup={groups.length < TASK_LABEL_GROUP_LIMIT}
        canCreateLabel={!atCapacity}
        onCreateGroup={() => setGroupEditor({})}
        onCreateLabel={() => startCreate()}
      />
      {view !== "Active" && (
        <PastWorkspaceLabels
          view={view}
          labels={matchingLabels(view === "Archived" ? archived : deleted)}
          counts={counts}
          renameId={lifecycle.renameId}
          hasName={(name) => canonical.some(({ nameKey }) => nameKey === taskLabelNameKey(name))}
          onRequestName={lifecycle.requestName}
          onRestore={lifecycle.restore}
        />
      )}
      {view === "Active" && (
        <>
          {atCapacity && (
            <p className="m-0 text-label text-fg-muted">{WORKSPACE_TASK_LABEL_LIMIT_MESSAGE}</p>
          )}
          {editor && !editor.label && editForm}
          {groupEditor && !groupEditor.group && groupForm}
          <WorkspaceActiveLabels
            sections={sections}
            ungrouped={ungrouped}
            groupForm={groupForm}
            groupEditorId={groupEditor?.group?.id}
            onRename={(group) => setGroupEditor({ group })}
            onSelection={(id, selection) => {
              void runGroupEdit({ kind: "selection", id, selection });
            }}
            onDelete={(id) => {
              void runGroupEdit({ kind: "delete", id });
            }}
            renderLabel={renderLabel}
          />
          {!editor && !groupEditor && matching.length === 0 && (
            <WorkspaceEmptyLabels
              query={query}
              empty={canonical.length === 0}
              atCapacity={atCapacity}
              onStarter={() => {
                void runGroupEdit({ kind: "starter" });
              }}
              onCreate={() => startCreate(query)}
            />
          )}
        </>
      )}
      {lifecycle.notice && (
        <WorkspaceLabelGroupNotice
          notice={lifecycle.notice}
          onUndo={() => lifecycle.notice?.undo?.()}
          onDismiss={lifecycle.clearNotice}
        />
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
          onUndo={(operationId) => void runGroupEdit({ kind: "undo", operationId })}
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
