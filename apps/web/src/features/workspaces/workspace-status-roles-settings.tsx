import {
  DEFAULT_TASK_STATUSES,
  TASK_STATUS_ROLES,
  TASK_STATUS_ROLE_ALLOWED_TEXT,
  TASK_STATUS_ROLE_ROW_LABELS,
  TASK_STATUS_ROLE_WHY,
  findTaskStatusByRole,
  isTaskStatusRoleAllowedInCategory,
  type TaskStatusRole,
  type TaskStatusRow,
} from "@sigo/tasks/contract";
import { ChevronDown } from "lucide-react";
import { useId, useRef, useState } from "react";

import { Popover, PopoverContent, PopoverTrigger, StatusPicker, cn } from "../../ui/index.ts";
import { TaskStatusGlyph } from "../tasks/index.ts";

export function WorkspaceStatusRolesSettings({
  rawStatuses,
  onMoveRole,
}: {
  readonly rawStatuses: readonly TaskStatusRow[];
  readonly onMoveRole: (role: TaskStatusRole, target: TaskStatusRow) => void;
}) {
  const [roleOpen, setRoleOpen] = useState<TaskStatusRole | null>(null);
  const rolesHeadingId = useId();
  const roleInputRef = useRef<HTMLInputElement>(null);
  return (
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
                    <ChevronDown aria-hidden="true" className="size-2.5 flex-none text-fg-subtle" />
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
                        onMoveRole(role, status);
                      }}
                      onEscape={() => setRoleOpen(null)}
                    />
                  )}
                </PopoverContent>
              </Popover>
              <span className="min-w-0 flex-1 truncate text-label text-fg-subtle max-lg:hidden">
                {TASK_STATUS_ROLE_ALLOWED_TEXT[role]}
              </span>
            </div>
          );
        })}
      </div>
    </section>
  );
}
