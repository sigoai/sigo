import {
  TASK_LABEL_COLORS,
  updateTaskLabelInputSchema,
  type TaskLabelColor,
  type TaskLabelRow,
  type TaskLabelGroupRow,
} from "@sigo/tasks/contract";
import { useId, useState } from "react";

import { Button, cn, Input, RadioGroup, RadioGroupItem } from "../../ui/index.ts";
import { Textarea } from "../../ui/textarea.tsx";
import { isTaskComposingKey } from "../tasks/index.ts";

export interface LabelFields {
  readonly name: string;
  readonly description: string;
  readonly color: TaskLabelColor;
  readonly groupId: string | null;
}

export function labelColorName(color: TaskLabelColor) {
  return color.charAt(6).toUpperCase() + color.slice(7);
}

export function LabelColorPalette({
  color,
  onChange,
  grid = false,
}: {
  readonly color: TaskLabelColor;
  readonly onChange: (color: TaskLabelColor) => void;
  readonly grid?: boolean;
}) {
  return (
    <RadioGroup
      aria-label="Color"
      value={color}
      onValueChange={(value) => {
        const selected = TASK_LABEL_COLORS.find((candidate) => candidate === value);
        if (selected) onChange(selected);
      }}
      className={cn("gap-0.5", grid ? "grid-cols-4" : "flex flex-1 flex-wrap")}
    >
      {TASK_LABEL_COLORS.map((token) => (
        <RadioGroupItem
          key={token}
          value={token}
          aria-label={labelColorName(token)}
          title={labelColorName(token)}
          className="grid size-7 cursor-pointer place-items-center ring-0 hover:bg-fill-hover data-[state=checked]:ring-1 data-[state=checked]:ring-line-control"
        >
          <span
            aria-hidden="true"
            className="size-3 rounded-capsule bg-current"
            style={{ color: "var(--" + token + ")" }}
          />
        </RadioGroupItem>
      ))}
    </RadioGroup>
  );
}

export function WorkspaceLabelEditor({
  initial,
  creating,
  groups,
  focusDescription,
  findDuplicate,
  onCancel,
  onMerge,
  onSave,
}: {
  readonly initial: LabelFields;
  readonly creating: boolean;
  readonly groups: readonly TaskLabelGroupRow[];
  readonly focusDescription: boolean;
  readonly findDuplicate: (name: string) => TaskLabelRow | undefined;
  readonly onMerge?: ((target: TaskLabelRow) => void) | undefined;
  readonly onCancel: () => void;
  readonly onSave: (fields: LabelFields) => void;
}) {
  const [fields, setFields] = useState<LabelFields>(() => ({
    name: initial.name,
    description: initial.description,
    color: initial.color,
    groupId: initial.groupId,
  }));
  const helperId = useId();
  const nameErrorId = useId();
  const duplicate = findDuplicate(fields.name);
  const invalid = !updateTaskLabelInputSchema.safeParse({
    id: "draft",
    name: fields.name,
    description: fields.description,
    color: fields.color,
  }).success;
  return (
    <form
      aria-label={creating ? "New label" : "Edit label"}
      className="my-1 flex flex-col gap-2.5 rounded-card bg-surface-group p-3 shadow-rest ring-1 ring-line-hair"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented || isTaskComposingKey(event)) return;
        event.stopPropagation();
        event.preventDefault();
        onCancel();
      }}
      onSubmit={(event) => {
        event.preventDefault();
        if (!invalid && !duplicate) onSave({ ...fields, name: fields.name.trim() });
      }}
    >
      <div className="relative">
        <span
          aria-hidden="true"
          className="pointer-events-none absolute top-3 left-3 size-2.5 rounded-capsule bg-current"
          style={{ color: "var(--" + fields.color + ")" }}
        />
        <Input
          autoFocus={!focusDescription}
          aria-label="Name"
          aria-invalid={!!duplicate}
          aria-describedby={duplicate ? nameErrorId : undefined}
          placeholder="Label name"
          value={fields.name}
          className="h-8 pl-8"
          onChange={(event) => setFields({ ...fields, name: event.currentTarget.value })}
        />
      </div>
      {duplicate && (
        <div className="flex flex-wrap items-center gap-2">
          <span id={nameErrorId} role="alert" className="text-label text-danger">
            {duplicate.name} already exists.
          </span>
          {onMerge && duplicate.archivedAt === null && (
            <Button
              type="button"
              variant="secondary"
              size="small"
              onClick={() => onMerge(duplicate)}
            >
              Merge into {duplicate.name}
            </Button>
          )}
        </div>
      )}
      <label className="flex items-center gap-2 text-label font-medium text-fg-muted">
        Group
        <select
          className="h-7 min-w-24 rounded-row border border-line-control bg-fill-regular px-2 text-label text-fg"
          value={fields.groupId === null ? "" : fields.groupId}
          onChange={(event) => setFields({ ...fields, groupId: event.currentTarget.value || null })}
        >
          <option value="">No group</option>
          {groups.map(({ id, name }) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
      </label>
      <label className="flex flex-col gap-1.5 text-label font-medium text-fg-muted">
        When to use it
        <Textarea
          autoFocus={focusDescription}
          aria-describedby={helperId}
          placeholder="Describe when this label applies"
          className="min-h-13 resize-y"
          value={fields.description}
          onChange={(event) => setFields({ ...fields, description: event.currentTarget.value })}
        />
      </label>
      <span id={helperId} className="text-label text-fg-subtle">
        Shown in the picker and read by agents.
      </span>
      <div className="flex flex-wrap items-center justify-end gap-2">
        <LabelColorPalette
          color={fields.color}
          onChange={(color) => setFields({ ...fields, color })}
        />
        <Button type="button" variant="ghost" size="small" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" size="small" disabled={invalid || !!duplicate}>
          {creating ? "Create label" : "Save"}
        </Button>
      </div>
    </form>
  );
}
