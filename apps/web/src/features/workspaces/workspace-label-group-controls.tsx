import {
  STARTER_TASK_LABELS,
  TASK_LABEL_NAME_LIMIT,
  taskLabelNameKey,
  type TaskLabelGroupRow,
  type TaskLabelRow,
} from "@sigo/tasks/contract";
import { Ellipsis } from "lucide-react";
import { useState } from "react";

import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
  Input,
  RadioGroup,
  RadioGroupItem,
} from "../../ui/index.ts";
import { isTaskComposingKey, TaskLabelDot } from "../tasks/index.ts";

const modes = { one: "One per Task", many: "Several per Task" } as const;

export function WorkspaceLabelGroupHeading({
  group,
  count,
  onRename,
  onSelection,
  onDelete,
}: {
  readonly group: TaskLabelGroupRow;
  readonly count: number;
  readonly onRename: () => void;
  readonly onSelection: (selection: TaskLabelGroupRow["selection"]) => void;
  readonly onDelete: () => void;
}) {
  return (
    <div className="flex h-8 items-center gap-2 rounded-row bg-fill-faint px-3 text-body">
      <h3 className="m-0 min-w-0 truncate text-body font-semibold">{group.name}</h3>
      <span className="text-label text-fg-subtle tabular-nums">{count}</span>
      <span className="ml-auto text-label text-fg-subtle">{modes[group.selection]}</span>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="small"
            iconOnly
            aria-label={`Actions for group ${group.name}`}
            className="size-6"
          >
            <Ellipsis aria-hidden="true" className="size-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={onRename}>Rename</DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuRadioGroup value={group.selection}>
            <DropdownMenuRadioItem value="one" onSelect={() => onSelection("one")}>
              {modes.one}
            </DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="many" onSelect={() => onSelection("many")}>
              {modes.many}
            </DropdownMenuRadioItem>
          </DropdownMenuRadioGroup>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={onDelete} className="text-danger">
            Delete group
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

export function WorkspaceMoveLabelMenu({
  groups,
  label,
  onMove,
  onCreate,
}: {
  readonly groups: readonly TaskLabelGroupRow[];
  readonly label: TaskLabelRow;
  readonly onMove: (groupId: string | null) => void;
  readonly onCreate: () => void;
}) {
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>Move to group</DropdownMenuSubTrigger>
      <DropdownMenuSubContent>
        <DropdownMenuRadioGroup
          value={label.groupId === null ? "no-group" : "group-" + label.groupId}
        >
          {groups.map((group) => (
            <DropdownMenuRadioItem
              key={group.id}
              value={"group-" + group.id}
              onSelect={() => onMove(group.id)}
            >
              {group.name}
            </DropdownMenuRadioItem>
          ))}
          <DropdownMenuRadioItem value="no-group" onSelect={() => onMove(null)}>
            No group
          </DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={onCreate}>New group…</DropdownMenuItem>
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}

export function WorkspaceLabelGroupEditor({
  group,
  groups,
  onCancel,
  onSave,
}: {
  readonly group?: TaskLabelGroupRow | undefined;
  readonly groups: readonly TaskLabelGroupRow[];
  readonly onCancel: () => void;
  readonly onSave: (name: string, selection: TaskLabelGroupRow["selection"]) => void;
}) {
  const [name, setName] = useState(group?.name ?? "");
  const [selection, setSelection] = useState<TaskLabelGroupRow["selection"]>(
    group?.selection ?? "one",
  );
  const key = taskLabelNameKey(name);
  const duplicate = groups.find(({ id, nameKey }) => id !== group?.id && key === nameKey);
  const disabled = !key || !!duplicate || Array.from(name.trim()).length > TASK_LABEL_NAME_LIMIT;
  return (
    <form
      aria-label={group ? "Rename group" : "New group"}
      className="my-1 flex flex-col gap-2 rounded-card bg-surface-group p-3 shadow-rest ring-1 ring-line-hair"
      onSubmit={(event) => {
        event.preventDefault();
        if (!disabled) onSave(name.trim(), selection);
      }}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented || isTaskComposingKey(event)) return;
        event.preventDefault();
        event.stopPropagation();
        onCancel();
      }}
    >
      <Input
        autoFocus
        aria-label="Group name"
        value={name}
        aria-invalid={!!duplicate}
        placeholder="Group name"
        onChange={(event) => setName(event.currentTarget.value)}
      />
      {duplicate && (
        <span role="alert" className="text-label text-danger">
          {duplicate.name} already exists.
        </span>
      )}
      {!group && (
        <RadioGroup
          aria-label="Labels per Task"
          value={selection}
          onValueChange={(value) => setSelection(value === "many" ? "many" : "one")}
          className="flex gap-3"
        >
          <label className="flex items-center gap-2 text-body">
            <RadioGroupItem value="one" />
            {modes.one}
          </label>
          <label className="flex items-center gap-2 text-body">
            <RadioGroupItem value="many" />
            {modes.many}
          </label>
        </RadioGroup>
      )}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" size="small" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" size="small" disabled={disabled}>
          {group ? "Save" : "Create group"}
        </Button>
      </div>
    </form>
  );
}

export function WorkspaceStarterLabelAction({ onAdd }: { readonly onAdd: () => void }) {
  return (
    <section
      aria-label="No labels"
      className="mx-auto flex w-full max-w-105 flex-col items-center gap-5"
    >
      <div className="flex flex-col gap-1.5">
        <h3 className="m-0 text-title-lg font-semibold">No labels yet</h3>
        <p className="m-0 text-body text-fg-muted">
          Labels sort Tasks across statuses and Projects. Start with a Type group, or make your own.
        </p>
      </div>
      <div className="w-full rounded-card bg-surface-group p-1.5 text-left shadow-rest ring-1 ring-line-hair">
        <div className="flex h-7.5 items-center justify-between px-2.5 text-body">
          <span className="font-semibold">Type</span>
          <span className="text-label text-fg-subtle">One per Task</span>
        </div>
        {STARTER_TASK_LABELS.map(({ name, color, description }) => (
          <div key={name} className="flex h-8 items-center gap-2.5 px-2.5 text-body">
            <TaskLabelDot color={color} />
            <span className="w-23 flex-none font-medium">{name}</span>
            <span className="min-w-0 truncate text-label text-fg-muted" title={description}>
              {description}
            </span>
          </div>
        ))}
      </div>
      <Button type="button" variant="accent" size="small" onClick={onAdd}>
        Add starter labels
      </Button>
    </section>
  );
}
