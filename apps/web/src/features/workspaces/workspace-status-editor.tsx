import {
  TASK_CATEGORY_LABELS,
  TASK_STATUS_COLORS,
  isStatusCategoryClosed,
  taskStatusDescriptionSchema,
  taskStatusNameSchema,
  type TaskStatusCategory,
  type TaskStatusColor,
  type TaskStatusRow,
} from "@sigo/tasks/contract";
import { useId, useState } from "react";

import { Button, cn, Input, RadioGroup, RadioGroupItem, Textarea } from "../../ui/index.ts";
import { isTaskComposingKey, TaskStatusGlyph } from "../tasks/index.ts";
import { labelColorName } from "./workspace-label-editor.tsx";

export interface StatusFields {
  readonly name: string;
  readonly description: string;
  readonly color: TaskStatusColor;
}

export function StatusColorPalette({
  category,
  color,
  onChange,
  grid = false,
}: {
  readonly category: TaskStatusCategory;
  readonly color: TaskStatusColor;
  readonly onChange: (color: TaskStatusColor) => void;
  readonly grid?: boolean;
}) {
  return (
    <RadioGroup
      aria-label="Color"
      value={color}
      onValueChange={(value) => {
        const selected = TASK_STATUS_COLORS.find((candidate) => candidate === value);
        if (selected) onChange(selected);
      }}
      className={cn("gap-0.5", grid ? "grid grid-cols-4" : "flex flex-1 flex-wrap")}
    >
      {TASK_STATUS_COLORS.map((token) => (
        <RadioGroupItem
          key={token}
          value={token}
          aria-label={labelColorName(token)}
          title={labelColorName(token)}
          className="data-[state=checked]:ring-1.5 grid size-7 cursor-pointer place-items-center rounded-capsule ring-0 hover:bg-fill-hover data-[state=checked]:ring-fill-primary"
        >
          <TaskStatusGlyph category={category} color={token} />
        </RadioGroupItem>
      ))}
    </RadioGroup>
  );
}

function firstIssueMessage(result: {
  readonly success: boolean;
  readonly error?: { readonly issues: readonly { readonly message: string }[] };
}): string | undefined {
  return result.success ? undefined : result.error?.issues[0]?.message;
}

export function WorkspaceStatusEditor({
  initial,
  creating,
  category,
  focusDescription,
  findDuplicate,
  onCancel,
  onSave,
}: {
  readonly initial: StatusFields;
  readonly creating: boolean;
  readonly category: TaskStatusCategory;
  readonly focusDescription: boolean;
  readonly findDuplicate: (name: string) => TaskStatusRow | undefined;
  readonly onCancel: () => void;
  readonly onSave: (fields: StatusFields) => void;
}) {
  const [fields, setFields] = useState<StatusFields>(() => ({ ...initial }));
  const nameErrorId = useId();
  const descriptionErrorId = useId();
  const helperId = useId();
  const nameParsed = taskStatusNameSchema.safeParse(fields.name);
  const descriptionParsed = taskStatusDescriptionSchema.safeParse(fields.description);
  const nameMessage = fields.name.trim().length > 0 ? firstIssueMessage(nameParsed) : undefined;
  const descriptionMessage = firstIssueMessage(descriptionParsed);
  const duplicate = nameParsed.success ? findDuplicate(nameParsed.data) : undefined;
  const invalid = !nameParsed.success || !descriptionParsed.success || !!duplicate;
  const categoryLabel = TASK_CATEGORY_LABELS[category];
  const closed = isStatusCategoryClosed(category);

  return (
    <form
      aria-label={creating ? `New status in ${categoryLabel}` : `Edit ${initial.name}`}
      className="my-1 flex w-full max-w-none flex-col gap-2.5 rounded-card bg-surface-group p-3 shadow-rest ring-1 ring-line-hair"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented || isTaskComposingKey(event)) return;
        event.stopPropagation();
        event.preventDefault();
        onCancel();
      }}
      onSubmit={(event) => {
        event.preventDefault();
        if (!invalid) onSave({ ...fields, name: fields.name.trim() });
      }}
    >
      <div className="flex flex-col gap-1.5">
        <div className="relative">
          <span
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 left-3 flex -translate-y-1/2 items-center"
          >
            <TaskStatusGlyph category={category} color={fields.color} size="sm" />
          </span>
          <Input
            autoFocus={!focusDescription}
            aria-label="Name"
            aria-invalid={!!duplicate || !!nameMessage}
            aria-describedby={duplicate || nameMessage ? nameErrorId : undefined}
            placeholder="Status name"
            value={fields.name}
            className="h-8 pl-8"
            onChange={(event) => setFields({ ...fields, name: event.currentTarget.value })}
          />
        </div>
        {duplicate ? (
          <span id={nameErrorId} role="alert" className="pl-0.5 text-label leading-4 text-danger">
            {duplicate.name} already exists.
          </span>
        ) : nameMessage ? (
          <span id={nameErrorId} role="alert" className="pl-0.5 text-label leading-4 text-danger">
            {nameMessage}
          </span>
        ) : null}
        {creating && (
          <span className="pl-0.5 text-label leading-4 text-fg-subtle">
            {`In ${categoryLabel}, so Tasks in it are ${closed ? "closed" : "open"}. A status keeps its category.`}
          </span>
        )}
      </div>
      <div className="flex flex-col gap-1.5">
        <label className="flex flex-col gap-1.5 text-label font-medium text-fg-muted">
          When to use it
          <Textarea
            autoFocus={focusDescription}
            aria-describedby={helperId}
            aria-invalid={descriptionMessage ? true : undefined}
            placeholder="For example: checked on a real iPhone and iPad before review."
            className="min-h-13 resize-y"
            value={fields.description}
            onChange={(event) => setFields({ ...fields, description: event.currentTarget.value })}
          />
        </label>
        {descriptionMessage && (
          <span id={descriptionErrorId} role="alert" className="pl-0.5 text-label text-danger">
            {descriptionMessage}
          </span>
        )}
        <span id={helperId} className="pl-0.5 text-label text-fg-subtle">
          Shown in the status menu. Agents read it too.
        </span>
      </div>
      <div className="flex items-center gap-2 pt-0.5">
        <StatusColorPalette
          category={category}
          color={fields.color}
          onChange={(color) => setFields({ ...fields, color })}
        />
        <Button type="button" variant="ghost" size="small" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" size="small" disabled={invalid}>
          {creating ? "Add status" : "Save"}
        </Button>
      </div>
    </form>
  );
}
