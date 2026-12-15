import type { ReactNode } from "react";

/** Visible field label in Settings forms (decision 0137): placeholders never stand in for it. */
export const SETTINGS_FIELD_LABEL_CLASS = "text-label font-medium text-fg-muted";

/** One Settings form control under its visible label; `htmlFor` names the control. */
export function SettingsField({
  label,
  htmlFor,
  children,
}: {
  readonly label: ReactNode;
  readonly htmlFor: string;
  readonly children: ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <label htmlFor={htmlFor} className={SETTINGS_FIELD_LABEL_CLASS}>
        {label}
      </label>
      {children}
    </div>
  );
}
