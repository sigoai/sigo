import type { ReactNode } from "react";

import { cn } from "../../ui/index.ts";

const FIELD_CLASS =
  "rounded-row border-0 bg-fill-faint text-body text-fg ring-1 ring-line-well ring-inset focus-within:ring-2 focus-within:ring-line-focus";

/** One line, 36px. Pass as `Input` `className`. */
export function skillInputClass(invalid = false): string {
  return cn("h-9 px-3", FIELD_CLASS, invalid && "ring-danger");
}

/** More lines; it grows with its text. */
export function skillTextareaClass(invalid = false): string {
  return cn("min-h-9 resize-none px-3 py-2", FIELD_CLASS, invalid && "ring-danger");
}

/** Id of a field's helper or error line, for the control's `aria-describedby`. */
export function fieldMessageId(controlId: string): string {
  return `${controlId}-message`;
}

/**
 * One field of a page over Materials (DeskBotMaterials `view=skill|import`): its name above, an
 * optional quiet action beside the name, the control, then a note, or what is wrong in its place.
 * Without `htmlFor` it names a value that is only read.
 */
export function SkillFormField({
  label,
  optional = false,
  htmlFor,
  action,
  helper,
  error,
  children,
}: {
  readonly label: string;
  readonly optional?: boolean | undefined;
  readonly htmlFor?: string | undefined;
  readonly action?: ReactNode;
  readonly helper?: ReactNode;
  readonly error?: ReactNode;
  readonly children: ReactNode;
}) {
  const labelClass = "text-label font-medium text-fg-muted";
  const labelContent = (
    <>
      {label}
      {optional && <span className="font-normal text-fg-subtle"> (optional)</span>}
    </>
  );
  const labelNode =
    htmlFor === undefined ? (
      <span className={labelClass}>{labelContent}</span>
    ) : (
      <label htmlFor={htmlFor} className={labelClass}>
        {labelContent}
      </label>
    );
  const message = error ?? helper;
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      {action === undefined ? (
        labelNode
      ) : (
        <div className="flex items-center justify-between gap-2">
          {labelNode}
          {action}
        </div>
      )}
      {children}
      {message !== undefined && (
        <p
          id={htmlFor === undefined ? undefined : fieldMessageId(htmlFor)}
          role={error === undefined ? undefined : "alert"}
          className={cn("m-0 text-label", error === undefined ? "text-fg-subtle" : "text-danger")}
        >
          {message}
        </p>
      )}
    </div>
  );
}
