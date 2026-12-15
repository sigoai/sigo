import type { ReactNode } from "react";

import { cn } from "../../ui/index.ts";

/** Visible field label in Settings forms (decisions 0139, 0140): placeholders never stand in for it. */
export const SETTINGS_FIELD_LABEL_CLASS = "text-label font-medium text-fg-muted";

/** 30px capsule well of a Settings field (decision 0139): `fill-regular`, an inset `line-well` hairline, a 2px `line-focus` ring. */
export const SETTINGS_FIELD_WELL_CLASS =
  "h-7.5 rounded-capsule border-0 bg-fill-regular text-body text-fg inset-ring-1 inset-ring-line-well outline-none focus-visible:ring-2 focus-visible:ring-line-focus";

/** Id of a field's helper line, for the control's `aria-describedby`. */
export function settingsFieldHelpId(htmlFor: string) {
  return `${htmlFor}-help`;
}

/**
 * One Settings form control under its visible label; `htmlFor` names the control, and a select fills the
 * field's width. The helper sits below (12/16 `fg-subtle`); an error replaces it in `danger`.
 */
export function SettingsField({
  label,
  htmlFor,
  helper,
  error,
  className,
  children,
}: {
  readonly label: ReactNode;
  readonly htmlFor: string;
  readonly helper?: ReactNode;
  readonly error?: ReactNode;
  readonly className?: string;
  readonly children: ReactNode;
}) {
  const help = error || helper;
  return (
    <div
      className={cn(
        "flex min-w-0 flex-col gap-1.5 *:data-[slot=native-select-wrapper]:w-full",
        className,
      )}
    >
      <label htmlFor={htmlFor} className={SETTINGS_FIELD_LABEL_CLASS}>
        {label}
      </label>
      {children}
      {help ? (
        <span
          id={settingsFieldHelpId(htmlFor)}
          className={cn("text-label", error ? "text-danger" : "text-fg-subtle")}
        >
          {help}
        </span>
      ) : null}
    </div>
  );
}
