import { taskStatusesCollectionDescriptor, tasksCollectionDescriptor } from "@sigo/tasks/client";
import {
  DEFAULT_TASK_STATUSES,
  TASK_CATEGORY_LABELS,
  TASK_STATUS_CATEGORIES,
  TASK_STATUS_ROLES,
  TASK_STATUS_ROLE_ALLOWED_TEXT,
  TASK_STATUS_ROLE_ROW_LABELS,
  TASK_STATUS_ROLE_WHY,
  WORKSPACE_TASK_STATUS_LIMIT,
  WORKSPACE_TASK_STATUS_LIMIT_MESSAGE,
  findTaskStatusByRole,
  isCanonicalTaskStatus,
  isStatusCategoryClosed,
  isTaskStatusRoleAllowedInCategory,
  resolveTaskStatus,
  taskStatusNameKey,
  type TaskStatusCategory,
  type TaskStatusRole,
  type TaskStatusRow,
} from "@sigo/tasks/contract";
import { useWorkspaceSyncCollection } from "@sigo/workspaces/headless";
import { ChevronDown, Plus, Search, X } from "lucide-react";
import { useId, useMemo, useRef, useState } from "react";

import {
  Button,
  Input,
  Popover,
  PopoverContent,
  PopoverTrigger,
  StatusPicker,
  cn,
} from "../../ui/index.ts";
import {
  TaskStatusGlyph,
  isEditableShortcutTarget,
  isTaskComposingKey,
  useOptionalWorkspaceTasksSession,
  type WorkspaceTasksContextValue,
} from "../tasks/index.ts";
import {
  compareCategoryRows,
  statusRolesText,
  useWorkspaceStatusActions,
} from "./workspace-status-actions.ts";
import { WorkspaceStatusEditor } from "./workspace-status-editor.tsx";
import { WorkspaceStatusNoticeToast } from "./workspace-status-notice.tsx";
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
  const [roleOpen, setRoleOpen] = useState<TaskStatusRole | null>(null);
  const rolesHeadingId = useId();
  const roleInputRef = useRef<HTMLInputElement>(null);
  const sectionRef = useRef<HTMLElement>(null);

  const canonical = rawStatuses.filter(isCanonicalTaskStatus).sort(compareCategoryRows);
  const query = filter.trim();
  const queryKey = taskStatusNameKey(query);
  const showFilter = canonical.length > 12;
  const atCapacity = canonical.length >= WORKSPACE_TASK_STATUS_LIMIT;
  const counts = useMemo(() => {
    const statusById = new Map(rawStatuses.map((status) => [status.id, status]));
    const next = new Map<string, number>();
    for (const task of tasks) {
      if (task.deletedAt !== null) continue;
      const status = resolveTaskStatus(task.statusId, statusById);
      if (status) next.set(status.id, (next.get(status.id) ?? 0) + 1);
    }
    return next;
  }, [rawStatuses, tasks]);
  const categoryRows = (category: TaskStatusCategory) =>
    canonical.filter((status) => status.category === category).sort(compareCategoryRows);
  const actions = useWorkspaceStatusActions({
    session,
    currentAccountId,
    rawStatuses,
    canonical,
    categoryRows,
  });
  const { editor, notice } = actions;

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
    return (
      <WorkspaceStatusSettingsRow
        key={status.id}
        status={status}
        statuses={canonical}
        count={counts.get(status.id) ?? 0}
        workspaceId={workspace.id}
        rolesText={statusRolesText(status)}
        colorOpen={actions.colorOpenId === status.id}
        dragging={actions.draggingId === status.id}
        dropTarget={actions.dropTargetId === status.id}
        canMoveUp={index > 0}
        canMoveDown={index < rows.length - 1}
        onColorOpen={(open) => actions.setColorOpenId(open ? status.id : null)}
        onColor={(color) => actions.changeColor(status, color)}
        onEdit={(focusDescription) => actions.startEdit(status, focusDescription)}
        onMove={(direction) =>
          actions.moveStatus(
            status,
            direction === "up" ? index - 1 : index + 1,
            `${status.name} moved ${direction}`,
          )
        }
        onDragStart={(event) => actions.handleDragStart(status, event)}
        onDragEnd={actions.handleDragEnd}
        onDragOver={(event) => actions.handleDragOver(status, event)}
        onDrop={(event) => actions.handleDrop(status, event)}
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
      <section aria-labelledby={rolesHeadingId} className="flex flex-col gap-1.5">
        <div className="flex items-baseline gap-2 px-1">
          <h4 id={rolesHeadingId} className="m-0 text-body font-semibold">
            Sigo moves Tasks
          </h4>
          <span className="text-label text-fg-subtle">
            Where a Task goes when something happens to it. Anyone can still move it by hand.
          </span>
        </div>
        <div className="flex flex-col rounded-card bg-fill-faint py-1 pr-1.5 pl-3">
          {TASK_STATUS_ROLES.map((role) => {
            const holder =
              findTaskStatusByRole(rawStatuses, role) ??
              findTaskStatusByRole(DEFAULT_TASK_STATUSES, role);
            const rowLabel = TASK_STATUS_ROLE_ROW_LABELS[role];
            const open = roleOpen === role;
            return (
              <div key={role} className="relative flex h-7 items-center gap-3">
                <span
                  id={`role-label-${role}`}
                  className="w-49 flex-none truncate text-body text-fg-muted"
                >
                  {rowLabel}
                </span>
                <Popover
                  open={open}
                  onOpenChange={(nextOpen) => {
                    setRoleOpen((current) => (nextOpen ? role : current === role ? null : current));
                  }}
                >
                  <PopoverTrigger asChild>
                    <button
                      id={`role-picker-${role}`}
                      type="button"
                      aria-haspopup="dialog"
                      aria-expanded={open}
                      aria-label={`${rowLabel}: ${holder?.name ?? ""}`}
                      className={cn(
                        "ring-hairline flex h-6 w-45 flex-none cursor-pointer items-center gap-2 rounded-row px-2 text-left text-body font-medium text-fg ring-line-hair outline-none focus-visible:ring-2 focus-visible:ring-line-focus",
                        open ? "bg-fill-selected" : "bg-surface-card hover:bg-fill-hover",
                      )}
                    >
                      {holder && <TaskStatusGlyph status={holder} statuses={rawStatuses} />}
                      <span className="min-w-0 flex-1 truncate">{holder?.name}</span>
                      <ChevronDown
                        aria-hidden="true"
                        className="size-2.5 flex-none text-fg-subtle"
                      />
                    </button>
                  </PopoverTrigger>
                  <PopoverContent
                    role="presentation"
                    variant="bare"
                    side="bottom"
                    align="start"
                    sideOffset={2}
                    className="status-picker-host w-auto"
                    onOpenAutoFocus={(event) => {
                      event.preventDefault();
                      roleInputRef.current?.focus();
                    }}
                  >
                    {open && (
                      <StatusPicker
                        mode="role"
                        statuses={rawStatuses.length > 0 ? rawStatuses : DEFAULT_TASK_STATUSES}
                        placeholder={`${rowLabel}\u2026`}
                        currentId={holder?.id}
                        keep={(status) => isTaskStatusRoleAllowedInCategory(role, status.category)}
                        why={TASK_STATUS_ROLE_WHY[role]}
                        inputRef={roleInputRef}
                        onSelect={(status) => {
                          setRoleOpen(null);
                          actions.moveRole(role, status);
                        }}
                        onEscape={() => setRoleOpen(null)}
                      />
                    )}
                  </PopoverContent>
                </Popover>
                <span className="min-w-0 flex-1 truncate text-label text-fg-subtle">
                  {TASK_STATUS_ROLE_ALLOWED_TEXT[role]}
                </span>
              </div>
            );
          })}
        </div>
      </section>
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
