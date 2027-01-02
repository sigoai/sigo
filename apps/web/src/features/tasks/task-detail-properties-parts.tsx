import type { TaskRow } from "@sigo/tasks/contract";
import type { WorkspaceMember, WorkspaceProject } from "@sigo/workspaces/contract";
import type { ComponentProps, ReactNode } from "react";

import { cn } from "../../ui/index.ts";
import { formatTaskDetailDate } from "./task-detail-helpers.ts";
import { TaskProjectPicker } from "./task-project-picker.tsx";

/** A value someone can press. Text without a mark starts where the marks start. */
export const FACT_VALUE_CLASS =
  "flex min-h-7.5 w-full min-w-0 items-center gap-2 rounded-row px-2 text-left text-body text-fg";
export const FACT_BUTTON_CLASS = cn(
  FACT_VALUE_CLASS,
  "cursor-pointer border-0 bg-transparent outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus data-[state=open]:bg-fill-selected",
);

export function DetailPropertyRow({
  label,
  children,
}: {
  readonly label: string;
  readonly children: ReactNode;
}) {
  return (
    <div className="flex min-h-7.5 items-start">
      <span className="w-18 flex-none text-label leading-7.5 text-fg-subtle">{label}</span>
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}

export interface FactLook {
  readonly glyph?: ReactNode;
  readonly text: string;
  /** Nothing is set. The text is then what a press does, or for a Guest that there is nothing. */
  readonly isEmpty?: boolean | undefined;
  readonly isOverdue?: boolean | undefined;
  /** Where the value comes from, such as the parent. */
  readonly origin?: string | undefined;
}

export function FactValue({ glyph, text, isEmpty, isOverdue, origin }: FactLook) {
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
      {origin && <span className="flex-none text-label text-fg-subtle">{origin}</span>}
    </>
  );
}

/** A fact that only can be read. */
export function FactText(look: FactLook) {
  return (
    <span className={FACT_VALUE_CLASS}>
      <FactValue {...look} />
    </span>
  );
}

/** The button of a fact. Its name begins with the fact, and has the words that can be seen. */
export function FactButton({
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
      className={FACT_BUTTON_CLASS}
    >
      <FactValue {...look} />
    </button>
  );
}

/** A fact of the one line in a narrow window. */
export const FACT_LINE_CLASS =
  "inline-flex h-6 min-w-0 items-center gap-1.75 text-label text-fg-muted";
export const FACT_LINE_BUTTON_CLASS = cn(
  FACT_LINE_CLASS,
  "-mx-1.5 cursor-pointer rounded-capsule border-0 bg-transparent px-1.5 outline-none hover:bg-fill-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus data-[state=open]:bg-fill-selected",
);

export function resolveCreatorLabel(
  task: TaskRow,
  members: readonly WorkspaceMember[],
  creatorFallbackName: string | undefined,
): string {
  const datePart = formatTaskDetailDate(task.createdAt);
  if (!task.createdBy) return datePart;
  const active = members.find((member) => member.accountId === task.createdBy);
  if (active) return `${datePart} by ${active.name}`;
  if (members.length > 0) {
    return creatorFallbackName
      ? `${datePart} by ${creatorFallbackName} (Former member)`
      : `${datePart} by Former member`;
  }
  return creatorFallbackName ? `${datePart} by ${creatorFallbackName}` : datePart;
}

/** A sub-task has the Project of its parent, and says so in the same line. */
export function DetailProjectProperty({
  task,
  projects,
  project,
  parentIdentifier,
  canMutate,
  onChangeProject,
}: {
  readonly task: TaskRow;
  readonly projects: readonly WorkspaceProject[];
  readonly project: WorkspaceProject | undefined;
  readonly parentIdentifier: string | null;
  readonly canMutate: boolean;
  readonly onChangeProject: (projectId: string | null) => void;
}) {
  if (task.parentTaskId !== null)
    return (
      <FactText
        text={project?.name ?? "None"}
        isEmpty={!project}
        origin={`as ${parentIdentifier ?? "its parent"}`}
      />
    );
  if (!canMutate) return <FactText text={project?.name ?? "None"} isEmpty={!project} />;
  return (
    <TaskProjectPicker
      projects={projects}
      projectId={project?.id ?? null}
      onChange={onChangeProject}
      trigger={
        <FactButton
          label="Project"
          look={{ text: project?.name ?? "Add to project", isEmpty: !project }}
        />
      }
    />
  );
}
