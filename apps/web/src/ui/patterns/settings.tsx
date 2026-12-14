import { RadioGroup as RadioGroupPrimitive, Slot } from "radix-ui";
import * as React from "react";

import { INSET_GROUP_CLASS } from "../lib/inset-group.ts";
import { cn } from "../lib/utils.ts";
import { RadioGroup } from "../radio-group.tsx";

interface SettingsSectionProps extends Omit<React.ComponentProps<"section">, "title"> {
  /** Section title (`label` 600, `fg-subtle`, h2) */
  title: React.ReactNode;
  /** One-line description under the title */
  description?: React.ReactNode;
  /** Actions on the right side of the title row */
  actions?: React.ReactNode;
}

/**
 * Section for settings pages (decision 0055): inset grouped heading + one or more SettingsGroups.
 * Spacing between sections is handled by the host; no outer margin here.
 */
function SettingsSection({
  title,
  description,
  actions,
  className,
  children,
  ...props
}: SettingsSectionProps) {
  const titleId = React.useId();
  return (
    <section
      data-slot="settings-section"
      aria-labelledby={props["aria-label"] !== undefined ? undefined : titleId}
      className={cn("flex flex-col gap-2", className)}
      {...props}
    >
      <div className="flex items-center gap-3 pl-3">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <h2 id={titleId} className="m-0 text-label font-semibold text-fg-subtle">
            {title}
          </h2>
          {description && <p className="m-0 text-label text-fg-subtle">{description}</p>}
        </div>
        {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
      </div>
      {children}
    </section>
  );
}

/** Inset grouped settings container (decisions 0056, 0134): `surface-group` card at rest elevation, `card` radius (12). */
function SettingsGroup({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="settings-group"
      className={cn("flex flex-col", INSET_GROUP_CLASS, className)}
      {...props}
    />
  );
}

interface SettingsRowProps extends React.ComponentProps<"div"> {
  /** Left-side label (`body` 500) */
  label: React.ReactNode;
  /** Description below the label (`body-sm` muted) */
  description?: React.ReactNode;
  /** Leading identity element on the left of the row. Does not express status. */
  leading?: React.ReactNode;
  /** Row layout: `inline` (default, label left + control right) or `stacked` (full-width control below label). */
  layout?: "inline" | "stacked";
  /**
   * ID of the right-side control. When set, renders the label as `<label htmlFor>` and attaches
   * `aria-describedby` for the description (when children is a single control element); when omitted, the right side is display-only.
   */
  htmlFor?: string;
}

/** Settings row: minimum height `--row-comfy`; after the first row a `--line-hair` divider inset 16px on both sides (decision 0134). */
function SettingsRow({
  label,
  description,
  leading,
  layout = "inline",
  htmlFor,
  className,
  children,
  ...props
}: SettingsRowProps) {
  const descriptionId = React.useId();
  // Description can only attach to a single control element; when children has multiple nodes or a fragment, render as-is without Slot (otherwise Radix Slot throws)
  const describes =
    htmlFor !== undefined &&
    description !== undefined &&
    React.isValidElement(children) &&
    children.type !== React.Fragment;
  const labelNode =
    htmlFor === undefined ? (
      <span className="text-body font-medium text-fg">{label}</span>
    ) : (
      <label htmlFor={htmlFor} className="cursor-pointer text-body font-medium text-fg">
        {label}
      </label>
    );
  const controlNode = describes ? (
    <Slot.Root aria-describedby={descriptionId}>{children}</Slot.Root>
  ) : (
    children
  );
  if (layout === "stacked") {
    return (
      <div
        data-slot="settings-row"
        data-layout="stacked"
        className={cn(
          "flex flex-col gap-2.5 px-panel-p pt-3 pb-4",
          "not-first:mx-panel-p not-first:border-t not-first:border-line-hair not-first:px-0",
          className,
        )}
        {...props}
      >
        <div className="flex min-w-0 flex-col gap-0.5">
          {labelNode}
          {description && (
            <span id={descriptionId} className="text-body-sm text-fg-muted">
              {description}
            </span>
          )}
        </div>
        {children !== undefined && <div data-slot="settings-row-control">{controlNode}</div>}
      </div>
    );
  }
  return (
    <div
      data-slot="settings-row"
      className={cn(
        "flex min-h-row-comfy items-center gap-4 px-panel-p py-3",
        "not-first:mx-panel-p not-first:border-t not-first:border-line-hair not-first:px-0",
        className,
      )}
      {...props}
    >
      {leading !== undefined && <div className="shrink-0">{leading}</div>}
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        {labelNode}
        {description && (
          <span id={descriptionId} className="text-body-sm text-fg-muted">
            {description}
          </span>
        )}
      </div>
      {children !== undefined && (
        <div
          data-slot="settings-row-control"
          className="flex shrink-0 items-center gap-2 text-body text-fg-muted"
        >
          {controlNode}
        </div>
      )}
    </div>
  );
}

interface SettingsChoiceGroupProps extends React.ComponentProps<typeof RadioGroup> {
  /** Screen-reader group name, e.g. "Theme". */
  "aria-label": string;
}

/**
 * Radio choice card group (DeskAppearance theme / terminal color scheme): equal-width grid.
 * Based on Radix RadioGroup; Tab lands on the checked card and arrow keys move and select across cards (roving tabindex).
 */
function SettingsChoiceGroup({ className, ...props }: SettingsChoiceGroupProps) {
  return (
    <RadioGroup
      data-slot="settings-choice-group"
      className={cn("grid auto-cols-fr grid-flow-col gap-3", className)}
      {...props}
    />
  );
}

interface SettingsChoiceCardProps extends React.ComponentProps<typeof RadioGroupPrimitive.Item> {
  /** Illustration in the upper half of the card (decorative; screen readers read only the card label). */
  preview?: React.ReactNode;
}

/**
 * Choice card (decision 0055/0056): 0.5px `line-hair` ring when unchecked, crisp 2px `accent` ring when checked.
 * Focus ring uses `outline`, separate from the checked ring, so both remain visible when focused and checked.
 */
function SettingsChoiceCard({ preview, className, children, ...props }: SettingsChoiceCardProps) {
  return (
    <RadioGroupPrimitive.Item
      data-slot="settings-choice-card"
      className={cn(
        "flex cursor-pointer flex-col gap-2 rounded-card border-0 bg-surface-card p-2 text-left text-body text-fg ring-[0.5px] ring-line-hair outline-none",
        "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-line-focus/50",
        "aria-checked:ring-2 aria-checked:ring-accent",
        className,
      )}
      {...props}
    >
      {preview !== undefined && <span aria-hidden="true">{preview}</span>}
      <span className="font-medium">{children}</span>
    </RadioGroupPrimitive.Item>
  );
}

export { SettingsChoiceCard, SettingsChoiceGroup, SettingsGroup, SettingsRow, SettingsSection };
export type {
  SettingsChoiceCardProps,
  SettingsChoiceGroupProps,
  SettingsRowProps,
  SettingsSectionProps,
};
