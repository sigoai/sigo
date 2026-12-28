import {
  canBeTaskAssignee,
  type TaskRow,
  memberAssignee,
  TASK_ASSIGNEE_ME,
  type TaskAssigneeFilter,
} from "@sigo/tasks/contract";
import type { WorkspaceMember } from "@sigo/workspaces/contract";
import { Check, X } from "lucide-react";
import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

import { cn, Popover, PopoverContent, PopoverTrigger } from "../../ui/index.ts";
import { TaskAssigneeAvatar } from "./task-glyphs.tsx";
import { CHIP_TRIGGER_CLASS } from "./task-picker-styles.ts";
import { isTaskComposingKey } from "./task-undo-stack.ts";
import { useTaskWorkConfirmation } from "./task-work-confirmation.tsx";

export interface TaskAssigneePickerProps {
  readonly value: string | null | undefined;
  readonly members: readonly WorkspaceMember[];
  readonly onChange: (accountId: string | null) => void;
  readonly open?: boolean | undefined;
  readonly onOpenChange?: ((open: boolean) => void) | undefined;
  readonly side?: "top" | "bottom";
  readonly align?: "start" | "center" | "end" | undefined;
  readonly trigger?: ReactNode | undefined;
  readonly count?: number;
  readonly canUnassign?: boolean;
  readonly tasks?: readonly TaskRow[];
}

export function TaskAssigneePicker({
  value,
  members,
  onChange,
  open,
  onOpenChange,
  side,
  align = "start",
  trigger,
  count = 1,
  canUnassign = value != null,
  tasks,
}: TaskAssigneePickerProps) {
  const [internalOpen, setInternalOpen] = useState(false);
  const confirmation = useTaskWorkConfirmation(members, (id) =>
    tasks?.find((task) => task.id === id),
  );
  const name = members.find((member) => member.accountId === value)?.name;
  const isOpen = open ?? internalOpen;
  function setOpen(next: boolean) {
    if (open === undefined) setInternalOpen(next);
    onOpenChange?.(next);
  }
  return (
    <>
      <Popover open={isOpen} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          {trigger ?? (
            <button type="button" className={CHIP_TRIGGER_CLASS}>
              <TaskAssigneeAvatar name={name} size="xs" withRole={false} />
              <span className="sr-only">{`Assignee: ${name ?? "Unassigned"}`}</span>
              <span aria-hidden="true" className="max-w-32 truncate">
                {name ?? "Unassigned"}
              </span>
            </button>
          )}
        </PopoverTrigger>
        {isOpen && (
          <AssigneeOptions
            members={members}
            align={align}
            side={side}
            value={value}
            count={count}
            canUnassign={canUnassign}
            onSelect={(accountId) => {
              setOpen(false);
              if (accountId === value) return;
              confirmation.request(tasks ?? [], accountId, () => onChange(accountId));
            }}
          />
        )}
      </Popover>
      {confirmation.dialog}
    </>
  );
}

interface AssigneeRow {
  readonly id: string | null;
  readonly filterValue: TaskAssigneeFilter;
  readonly name: string;
  readonly text: string;
  readonly note: string;
  readonly label: string;
  readonly selected: boolean;
}

export interface AssigneeFilterOptions {
  readonly members: readonly WorkspaceMember[];
  readonly selected: readonly TaskAssigneeFilter[];
  readonly onToggle: (value: TaskAssigneeFilter) => void;
}

type AssigneeOptionsProps = {
  readonly members: readonly WorkspaceMember[];
  readonly side?: "top" | "bottom" | undefined;
  readonly align: "start" | "center" | "end";
} & (
  | {
      readonly value: string | null | undefined;
      readonly count: number;
      readonly canUnassign: boolean;
      readonly onSelect: (accountId: string | null) => void;
    }
  | (AssigneeFilterOptions & { readonly restoreFocus: () => boolean })
);

export function AssigneeOptions(props: AssigneeOptionsProps) {
  const { members, align } = props;
  const filter = "selected" in props;
  const listId = useId();
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [highlight, setHighlight] = useState<string | null>();
  const search = query.trim().toLocaleLowerCase();
  const matches = (text: string) => text.toLocaleLowerCase().includes(search);
  const label = filter
    ? "Filter by Assignee"
    : props.count > 1
      ? `Assign ${props.count} Tasks`
      : "Assignee";
  const placeholder = filter ? label : props.count > 1 ? `${label} to…` : "Assign to…";
  const people = members
    .filter((member) => canBeTaskAssignee(member.role))
    .sort((a, b) => Number(b.you) - Number(a.you) || a.name.localeCompare(b.name));
  const rows: AssigneeRow[] = people.map((member) => {
    const id = member.accountId;
    const named =
      filter &&
      props.selected.some(
        (item) => item !== TASK_ASSIGNEE_ME && item?.kind === "member" && item.accountId === id,
      );
    const filterValue = member.you && !named ? TASK_ASSIGNEE_ME : memberAssignee(id);
    const current = !filter && props.value === id;
    const self = member.you && !current && !named;
    const text = self ? (filter ? "Me" : "Assign to me") : member.name;
    return {
      id,
      filterValue,
      name: member.name,
      text,
      note: self ? member.name : member.you ? "You" : "",
      label: filter || current || self ? text : `Assign to ${text}`,
      selected: filter ? named || props.selected.includes(filterValue) : current,
    };
  });
  if (filter || props.canUnassign) {
    const text = filter ? "Unassigned" : "Unassign";
    rows.push({
      id: null,
      filterValue: null,
      name: "",
      text,
      note: "",
      label: text,
      selected: filter && props.selected.includes(null),
    });
  }
  const visible = rows.filter((row) => matches(row.text) || (row.name && matches(row.name)));
  const guest = members.find((member) => member.role === "guest" && matches(member.name));
  const active =
    visible.find((row) => row.id === highlight) ??
    visible.find((row) => filter || !row.selected) ??
    visible[0];
  const optionId = (id: string | null) =>
    id === null ? `${listId}-none` : `${listId}-member-${id}`;

  function select(row: AssigneeRow) {
    if (filter) props.onToggle(row.filterValue);
    else props.onSelect(row.id);
  }

  function handleKey(event: KeyboardEvent<HTMLInputElement>) {
    if (isTaskComposingKey(event.nativeEvent)) return;
    if (event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();
      if (active) select(active);
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const index = active ? visible.indexOf(active) : -1;
      const next = visible[index + (event.key === "ArrowDown" ? 1 : -1)];
      if (next) {
        setHighlight(next.id);
        document.getElementById(optionId(next.id))?.scrollIntoView?.({ block: "nearest" });
      }
    }
  }

  return (
    <PopoverContent
      aria-label={label}
      variant="bare"
      align={align}
      side={props.side}
      className="flex max-h-(--radix-popover-content-available-height) w-66 flex-col text-body"
      onOpenAutoFocus={(event) => {
        event.preventDefault();
        input.current?.focus();
      }}
      onCloseAutoFocus={(event) => {
        // A rapid submission can already have focused the title of the next Task.
        const focused = document.activeElement;
        if ((filter && props.restoreFocus()) || (focused && focused !== document.body)) {
          event.preventDefault();
        }
      }}
    >
      <div className="flex h-9 flex-none items-center gap-2 border-b border-line pr-2 pl-3">
        <input
          ref={input}
          role="combobox"
          aria-label={placeholder}
          aria-controls={listId}
          aria-expanded="true"
          aria-autocomplete="list"
          aria-activedescendant={active && optionId(active.id)}
          autoComplete="off"
          placeholder={placeholder}
          value={query}
          className="min-w-0 flex-1 bg-transparent caret-accent outline-hidden placeholder:text-fg-subtle"
          onChange={(event) => {
            setQuery(event.currentTarget.value);
            setHighlight(undefined);
          }}
          onKeyDown={handleKey}
        />
        {query && (
          <button
            type="button"
            aria-label="Clear search"
            className="grid size-5 place-items-center rounded-capsule bg-fill-regular text-fg-muted"
            onClick={() => {
              setQuery("");
              setHighlight(undefined);
              input.current?.focus();
            }}
          >
            <X aria-hidden="true" className="size-2.5" />
          </button>
        )}
      </div>
      <div
        id={listId}
        role="listbox"
        aria-label="People"
        aria-multiselectable={filter}
        className="overflow-y-auto p-1"
      >
        {visible.map((row) => (
          <div
            key={optionId(row.id)}
            className={cn(
              row.id === null && visible.length > 1 && "mt-1 border-t border-line pt-1",
            )}
          >
            <div
              role="option"
              id={optionId(row.id)}
              aria-label={row.label}
              aria-selected={row.selected}
              className={cn(
                "flex h-7 cursor-pointer items-center gap-2 rounded-inner px-2",
                row === active && "bg-fill-strong",
              )}
              onPointerMove={() => setHighlight(row.id)}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => select(row)}
            >
              {filter && (
                <span
                  aria-hidden="true"
                  className={cn(
                    "grid size-4 place-items-center rounded-inner",
                    row.selected
                      ? "bg-fill-primary text-fg-on-primary"
                      : "border border-line-control",
                  )}
                >
                  {row.selected && <Check className="size-2.5" />}
                </span>
              )}
              <TaskAssigneeAvatar name={row.name} size="sm" withRole={false} />
              <span className="truncate">{row.text}</span>
              <span className="flex-1 truncate text-right text-label text-fg-subtle">
                {row.note}
              </span>
              {!filter && row.selected && (
                <Check aria-hidden="true" className="size-3.5 text-fg-muted" />
              )}
            </div>
          </div>
        ))}
      </div>
      {visible.length === 0 && (
        <p role="status" className="px-3 pb-2 text-fg-muted">
          {guest
            ? `${guest.name} is a Guest. Guests cannot be assigned.`
            : "Nobody in this Workspace has that name."}
        </p>
      )}
    </PopoverContent>
  );
}
