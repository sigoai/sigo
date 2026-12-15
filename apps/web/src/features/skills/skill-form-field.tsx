import type { ReactNode } from "react";

import { cn } from "../../ui/index.ts";

/**
 * Single-line field (decision 0139): the house `Input` at 30px on `fill-regular`, capsule-shaped,
 * with a 2px `line-focus` ring outside it on focus. Pass as `Input` `className` with `size="sm"`.
 */
export function skillInputClass(invalid = false): string {
  return cn(
    "h-7.5 px-3 text-body focus-within:ring-2",
    invalid ? "focus-within:ring-danger" : "focus-within:ring-line-focus",
  );
}

/** Multi-line field (house `Textarea`, `radius-card`): sans 13/18, or mono 12/18 for SKILL.md bodies. */
export function skillTextareaClass(mono = false): string {
  return cn(
    "min-h-12.5 resize-none px-3 focus-visible:ring-2 focus-visible:ring-line-focus aria-invalid:focus-visible:ring-danger",
    mono ? "py-2.25 font-mono text-body-sm" : "py-1.5 text-body leading-4.5",
  );
}

/** Id of a field's helper or error line, for the control's `aria-describedby`. */
export function fieldMessageId(controlId: string): string {
  return `${controlId}-message`;
}

/**
 * One field of a Bot home form (decision 0139): a visible label above (12/16, 500, `fg-muted`,
 * inset 4px), an optional quiet action on the label row, the control, then the helper (12/16
 * `fg-subtle`) or, when present, the error in `danger` in its place. Without `htmlFor` the label is
 * plain text over a read-only value.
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
  const labelClass = "px-1 text-label font-medium text-fg-muted";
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
          className={cn(
            "m-0 px-1 text-label",
            error === undefined ? "text-fg-subtle" : "text-danger",
          )}
        >
          {message}
        </p>
      )}
    </div>
  );
}
