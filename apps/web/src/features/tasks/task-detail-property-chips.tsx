import { assigneeAccountId } from "@sigo/tasks/contract";
import { Hourglass } from "lucide-react";
import { useRef, useState, type ComponentProps } from "react";

import { cn } from "../../ui/index.ts";
import { TaskAgentProperty } from "./task-agent-property.tsx";
import {
  FACT_LINE_BUTTON_CLASS,
  FACT_LINE_CLASS,
  type FactLook,
} from "./task-detail-properties-parts.tsx";
import {
  pickerOpener,
  TaskDetailFacts,
  taskFactLooks,
  type TaskDetailPropertiesProps,
} from "./task-detail-properties.tsx";
import {
  TaskAssigneePicker,
  TaskDueDatePicker,
  TaskPriorityPicker,
  TaskStatusPicker,
} from "./task-pickers.tsx";

/**
 * The facts of a narrow window: what decides something in one line under the title, and the rest behind `More`
 * (DeskTaskDetail board, `width=narrow`, decision 0273).
 */
export function TaskDetailPropertyChips(props: TaskDetailPropertiesProps) {
  const { task, activePicker, onActivePickerChange } = props;
  const [isOpen, setOpen] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  // A shortcut can open the picker of a fact that the line does not have.
  const isOutsideLine =
    activePicker === "labels" ||
    (activePicker === "priority" && task.priority === "none") ||
    (activePicker === "dueDate" && !task.dueDate);
  if (isOutsideLine && !isOpen) setOpen(true);

  const more = (
    <button
      ref={toggle}
      type="button"
      aria-expanded={isOpen}
      aria-label={isOpen ? "Less about this Task" : "More about this Task"}
      onClick={() => {
        setOpen(!isOpen);
        onActivePickerChange(null);
        // The button moves between the line and the list. The focus goes with it.
        requestAnimationFrame(() => toggle.current?.focus());
      }}
      className={FACT_LINE_BUTTON_CLASS}
    >
      {isOpen ? "Less" : "More"}
    </button>
  );

  if (isOpen)
    return (
      <section
        aria-label="Properties"
        data-slot="task-detail-properties"
        className="-mt-3 flex max-w-90 flex-col items-start gap-2"
      >
        <TaskDetailFacts {...props} />
        {more}
      </section>
    );
  return (
    <ul
      aria-label="Properties"
      data-slot="task-detail-property-chips"
      className="m-0 -mt-3 flex list-none flex-wrap items-center gap-x-4 gap-y-1 p-0"
    >
      <FactLine {...props} />
      <li className="flex">{more}</li>
    </ul>
  );
}

function LineValue({ glyph, text, isEmpty, isOverdue }: FactLook) {
  return (
    <>
      {glyph && (
        <span aria-hidden="true" className="grid min-w-3.5 flex-none place-items-center">
          {glyph}
        </span>
      )}
      <span
        className={cn(
          "truncate",
          isEmpty && "text-fg-subtle",
          isOverdue && "text-status-attention",
        )}
      >
        {text}
      </span>
    </>
  );
}

function LineButton({
  label,
  look,
  ...props
}: Omit<ComponentProps<"button">, "type" | "children"> & {
  readonly label: string;
  readonly look: FactLook;
}) {
  return (
    <button
      type="button"
      {...props}
      aria-label={`${label}: ${look.text}`}
      className={FACT_LINE_BUTTON_CLASS}
    >
      <LineValue {...look} />
    </button>
  );
}

function LineText({ label, look }: { readonly label: string; readonly look: FactLook }) {
  return (
    <span className={FACT_LINE_CLASS}>
      <span className="sr-only">{label}: </span>
      <LineValue {...look} />
    </span>
  );
}

function FactLine(props: TaskDetailPropertiesProps) {
  const { task, statuses, members, canMutate, now, waiting } = props;
  const looks = taskFactLooks(props);
  const picker = pickerOpener(props);
  const due = { ...looks.dueDate, text: `Due ${looks.dueDate.text}` };
  return (
    <>
      <li className="flex min-w-0">
        {canMutate ? (
          <TaskStatusPicker
            value={task.statusId}
            statuses={statuses}
            {...picker("status")}
            onChange={props.onChangeStatus}
            trigger={<LineButton label="Status" look={looks.status} />}
          />
        ) : (
          <LineText label="Status" look={looks.status} />
        )}
      </li>
      {waiting && (
        <li className={FACT_LINE_CLASS}>
          <Hourglass aria-hidden="true" className="size-3.25 flex-none" strokeWidth={1.5} />
          {waiting}
        </li>
      )}
      {!looks.priority.isEmpty && (
        <li className="flex min-w-0">
          {canMutate ? (
            <TaskPriorityPicker
              value={task.priority}
              {...picker("priority")}
              onChange={props.onChangePriority}
              trigger={<LineButton label="Priority" look={looks.priority} />}
            />
          ) : (
            <LineText label="Priority" look={looks.priority} />
          )}
        </li>
      )}
      <li className="flex min-w-0">
        {canMutate ? (
          <TaskAssigneePicker
            value={assigneeAccountId(task.assignee)}
            members={members}
            {...picker("assignee")}
            onChange={props.onChangeAssignee}
            trigger={<LineButton label="Assignee" look={looks.assignee} />}
          />
        ) : (
          <LineText label="Assignee" look={looks.assignee} />
        )}
      </li>
      {task.work && (
        <li className="flex min-w-0">
          <TaskAgentProperty task={task} work={task.work} now={now} />
        </li>
      )}
      {task.dueDate && (
        <li className="flex min-w-0">
          {canMutate ? (
            <TaskDueDatePicker
              value={task.dueDate}
              now={now}
              {...picker("dueDate")}
              onChange={props.onChangeDueDate}
              trigger={<LineButton label="Due date" look={due} />}
            />
          ) : (
            <span className={FACT_LINE_CLASS}>
              <LineValue {...due} />
            </span>
          )}
        </li>
      )}
    </>
  );
}
