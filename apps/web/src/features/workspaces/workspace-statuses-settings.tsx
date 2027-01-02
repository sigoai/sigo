import { taskStatusesCollectionDescriptor, tasksCollectionDescriptor } from "@sigo/tasks/client";
import {
  DEFAULT_TASK_STATUSES,
  TASK_CATEGORY_LABELS,
  TASK_STATUS_CATEGORIES,
  TASK_STATUS_ROLE_LABELS,
  WORKSPACE_TASK_STATUS_LIMIT,
  WORKSPACE_TASK_STATUS_LIMIT_MESSAGE,
  isCanonicalTaskStatus,
  isStatusCategoryClosed,
  resolveTaskStatus,
  taskStatusNameKey,
  type TaskStatusCategory,
  type TaskStatusRow,
} from "@sigo/tasks/contract";
import { useWorkspaceSyncCollection } from "@sigo/workspaces/headless";
import { Plus, Search, X } from "lucide-react";
import { useRef, useState } from "react";

import { DragSurface } from "../../ui/drag-and-drop.tsx";
import { Button, Input } from "../../ui/index.ts";
import { useRowReordering } from "../../ui/use-row-reordering.ts";
import {
  isEditableShortcutTarget,
  isTaskComposingKey,
  TaskStatusGlyph,
  useOptionalWorkspaceTasksSession,
  type WorkspaceTasksContextValue,
} from "../tasks/index.ts";
import {
  compareCategoryRows,
  statusRolesText,
  useWorkspaceStatusActions,
} from "./workspace-status-actions.ts";
import { StatusDeletePicker } from "./workspace-status-delete-picker.tsx";
import {
  statusDeleteBlockedReason,
  statusDeleteTargets,
  statusDeleteWhy,
} from "./workspace-status-delete.ts";
import { WorkspaceStatusEditor } from "./workspace-status-editor.tsx";
import { WorkspaceStatusNoticeToast } from "./workspace-status-notice.tsx";
import { WorkspaceStatusRolesSettings } from "./workspace-status-roles-settings.tsx";
import { WorkspaceStatusSettingsRow } from "./workspace-status-settings-row.tsx";

export function WorkspaceStatusesSettings() {
  const sync = useOptionalWorkspaceTasksSession();
  if (!sync)
    return (
      <p role="status" className="text-body text-fg-muted">
        Loading statuses…
      </p>
    );
  if (!sync.canMutate) return null;
  return <ConnectedWorkspaceStatuses sync={sync} />;
}

function ConnectedWorkspaceStatuses({ sync }: { readonly sync: WorkspaceTasksContextValue }) {
  const { session, workspace, currentAccountId } = sync;
  const { items: rawStatuses, isReady } = useWorkspaceSyncCollection(
    session,
    taskStatusesCollectionDescriptor,
  );
  const { items: tasks } = useWorkspaceSyncCollection(session, tasksCollectionDescriptor);
  const [filter, setFilter] = useState("");
  const sectionRef = useRef<HTMLElement>(null);

  const canonical = rawStatuses.filter(isCanonicalTaskStatus).sort(compareCategoryRows);
  const query = filter.trim();
  const queryKey = taskStatusNameKey(query);
  const showFilter = canonical.length > 12;
  const atCapacity = canonical.length >= WORKSPACE_TASK_STATUS_LIMIT;
  const statusById = new Map(rawStatuses.map((status) => [status.id, status]));
  const counts = new Map<string, number>();
  for (const task of tasks) {
    if (task.deletedAt !== null) continue;
    const status = resolveTaskStatus(task.statusId, statusById);
    if (status) counts.set(status.id, (counts.get(status.id) ?? 0) + 1);
  }
  const categoryRows = (category: TaskStatusCategory) =>
    canonical.filter((status) => status.category === category).sort(compareCategoryRows);
  const actions = useWorkspaceStatusActions({
    session,
    currentAccountId,
    rawStatuses,
    categoryRows,
  });
  const { editor, notice } = actions;
  const reorder = useRowReordering({
    rows: canonical
      .filter(
        (status) =>
          matchesQuery(status) && !(editor?.mode === "edit" && editor.status.id === status.id),
      )
      .map((status) => ({
        id: status.id,
        name: status.name,
        group: status.category,
      })),
    onCommit: (sourceId, targetId) => {
      const source = canonical.find((status) => status.id === sourceId);
      const target = canonical.find((status) => status.id === targetId);
      if (!source || !target || source.category !== target.category) return;
      const index = categoryRows(source.category).findIndex((status) => status.id === targetId);
      if (index >= 0) actions.moveStatus(source, index, `${source.name} moved`);
    },
  });

  function matchesQuery(status: TaskStatusRow): boolean {
    return (
      queryKey.length === 0 ||
      status.nameKey.includes(queryKey) ||
      taskStatusNameKey(status.description).includes(queryKey)
    );
  }

  function findDuplicate(status: TaskStatusRow | undefined, name: string) {
    const key = taskStatusNameKey(name);
    return canonical.find((candidate) => candidate.id !== status?.id && candidate.nameKey === key);
  }

  function renderStatusRow(status: TaskStatusRow, index: number, rows: readonly TaskStatusRow[]) {
    const editing = editor?.mode === "edit" && editor.status.id === status.id;
    if (editing && editor) {
      return (
        <li key={status.id} aria-label={status.name}>
          <WorkspaceStatusEditor
            key={`edit-${status.id}`}
            initial={editor.initial}
            creating={false}
            category={status.category}
            focusDescription={editor.focusDescription}
            findDuplicate={(name) => findDuplicate(status, name)}
            onCancel={actions.cancelEditor}
            onSave={actions.saveEditor}
          />
        </li>
      );
    }
    const count = counts.get(status.id) ?? 0;
    const directDelete = count === 0 && status.roles.length === 0;
    const deleteTargets = directDelete ? [] : statusDeleteTargets(status, canonical);
    const deleteOpen = actions.deleteOpenId === status.id && deleteTargets.length > 0;
    return (
      <WorkspaceStatusSettingsRow
        key={status.id}
        model={{
          status,
          statuses: canonical,
          count,
          address: workspace.address,
          rolesText: statusRolesText(status),
        }}
        state={{
          colorOpen: actions.colorOpenId === status.id,
          deleteOpen,
          deleteBlockedReason: statusDeleteBlockedReason(status, canonical, count),
          keyboardLifted: reorder.keyboard && reorder.sourceId === status.id,
          dropPosition: reorder.targetId === status.id ? reorder.position : undefined,
          canMoveUp: index > 0,
          canMoveDown: index < rows.length - 1,
        }}
        deletePicker={
          deleteOpen ? (
            <div className="absolute right-1.5 bottom-9 z-10 w-75">
              <StatusDeletePicker
                statuses={rawStatuses.length > 0 ? rawStatuses : DEFAULT_TASK_STATUSES}
                source={{
                  id: status.id,
                  name: status.name,
                  taskCount: count,
                  roles: status.roles.map((role) => TASK_STATUS_ROLE_LABELS[role]),
                }}
                allowedStatusIds={deleteTargets.map((target) => target.id)}
                why={statusDeleteWhy(status)}
                onSelect={(target) => actions.deleteStatusInto(status, target, count)}
                onEscape={actions.closeDelete}
              />
            </div>
          ) : undefined
        }
        actions={{
          onColorOpen: (open) => actions.setColorOpenId(open ? status.id : null),
          onColor: (color) => actions.changeColor(status, color),
          onEdit: (focusDescription) => actions.startEdit(status, focusDescription),
          onMove: (direction) =>
            actions.moveStatus(
              status,
              direction === "up" ? index - 1 : index + 1,
              `${status.name} moved ${direction}`,
            ),
          onDelete: () => {
            if (directDelete) actions.deleteStatusDirect(status);
            else actions.openDelete(status);
          },
          onKeyDown: (event) => reorder.onKeyDown(event, status.id),
          onBlur: () => reorder.onBlur(status.id),
        }}
      />
    );
  }

  if (!isReady) {
    return (
      <p role="status" className="text-body text-fg-muted">
        Loading statuses…
      </p>
    );
  }

  const visibleCategories = TASK_STATUS_CATEGORIES.filter((category) => {
    if (!query) return true;
    const creating = editor?.mode === "create" && editor.category === category;
    return creating || categoryRows(category).some(matchesQuery);
  });

  return (
    <section
      ref={sectionRef}
      tabIndex={-1}
      aria-label="Workspace statuses"
      className="flex flex-col gap-3.5 outline-none"
      onKeyDown={(event) => {
        if (!notice?.undo || event.defaultPrevented || isTaskComposingKey(event)) return;
        if (!(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey) return;
        if (event.key.toLowerCase() !== "z" || isEditableShortcutTarget(event.target)) return;
        event.preventDefault();
        event.stopPropagation();
        actions.undoNotice();
      }}
    >
      <p className="m-0 text-label leading-4.5 text-fg-muted">
        Every status belongs to a category. The category sets the icon, the order in lists, and
        whether a Task counts as done.
      </p>
      {showFilter && (
        <div className="flex items-center justify-end">
          <div className="relative w-44 max-w-full">
            <Search
              aria-hidden="true"
              className="pointer-events-none absolute top-2 left-2.5 size-3.5 text-fg-subtle"
            />
            <Input
              type="search"
              aria-label="Filter statuses"
              placeholder="Filter statuses"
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
        </div>
      )}
      {atCapacity && (
        <p className="m-0 text-label text-fg-muted">{WORKSPACE_TASK_STATUS_LIMIT_MESSAGE}</p>
      )}
      <WorkspaceStatusRolesSettings
        rawStatuses={rawStatuses}
        onMoveRole={(role, target) => actions.moveRole(role, target)}
      />
      <p role="status" className="sr-only">
        {reorder.announcement}
      </p>
      <DragSurface
        onStart={reorder.onStart}
        onMove={reorder.onMove}
        onEnd={reorder.onEnd}
        overlay={(id) => {
          const status = canonical.find((row) => row.id === id);
          return (
            status && (
              <div
                inert
                className="pointer-events-none flex min-h-8.5 w-fit max-w-full items-center gap-2 rounded-row bg-surface-popover px-2 text-body text-fg-on-popover shadow-overlay ring-1 ring-line-overlay"
              >
                <TaskStatusGlyph status={status} statuses={canonical} />
                <span className="font-medium">{status.name}</span>
                <span className="min-w-0 truncate text-label text-fg-muted">
                  {status.description}
                </span>
              </div>
            )
          );
        }}
      >
        <div className="flex flex-col gap-1.5">
          {visibleCategories.map((category) => {
            const label = TASK_CATEGORY_LABELS[category];
            const allRows = categoryRows(category);
            const rows = allRows.filter(matchesQuery);
            const creating = editor?.mode === "create" && editor.category === category;
            return (
              <section key={category} aria-label={label} className="flex flex-col">
                <h4 className="m-0 flex h-7 items-center gap-2 rounded-row bg-fill-faint pr-1.5 pl-3 text-body font-semibold">
                  <span>{label}</span>
                  <span className="text-label font-normal text-fg-subtle">
                    {isStatusCategoryClosed(category) ? "closed" : "open"}
                  </span>
                  <span className="flex-1" />
                  <Button
                    type="button"
                    variant="ghost"
                    size="small"
                    iconOnly
                    aria-label={`Add a status to ${label}`}
                    title={atCapacity ? WORKSPACE_TASK_STATUS_LIMIT_MESSAGE : undefined}
                    disabled={atCapacity}
                    className="size-6 text-fg-subtle"
                    onClick={() => actions.startCreate(category, atCapacity)}
                  >
                    <Plus aria-hidden="true" className="size-3" />
                  </Button>
                </h4>
                <ul className="m-0 list-none p-0">
                  {rows.map((status) => {
                    const fullIndex = allRows.findIndex((row) => row.id === status.id);
                    return renderStatusRow(status, fullIndex, allRows);
                  })}
                  {creating && editor?.mode === "create" && (
                    <li key={`new-${category}`}>
                      <WorkspaceStatusEditor
                        key={`create-${category}`}
                        initial={editor.initial}
                        creating
                        category={category}
                        focusDescription={editor.focusDescription}
                        findDuplicate={(name) => findDuplicate(undefined, name)}
                        onCancel={actions.cancelEditor}
                        onSave={actions.saveEditor}
                      />
                    </li>
                  )}
                </ul>
              </section>
            );
          })}
          {query && visibleCategories.length === 0 && (
            <p className="m-0 text-body text-fg-muted">{`No status matches "${query}".`}</p>
          )}
        </div>
      </DragSurface>
      {notice && (
        <WorkspaceStatusNoticeToast
          notice={notice}
          onUndo={actions.undoNotice}
          onDismiss={actions.dismissNotice}
        />
      )}
    </section>
  );
}
