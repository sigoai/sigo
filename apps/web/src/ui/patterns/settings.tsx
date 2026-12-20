import { RadioGroup as RadioGroupPrimitive, Slot } from "radix-ui";
import * as React from "react";

import { INSET_GROUP_CLASS } from "../lib/inset-group.ts";
import { cn } from "../lib/utils.ts";
import { RadioGroup } from "../radio-group.tsx";

/**
 * Whether the primitives draw the open list (decision 0158). `SettingsPage` turns it on; elsewhere, such as Workspace
 * settings, which 0158 does not cover yet, they keep the 0143 inset groups.
 */
const OpenListContext = React.createContext(false);

/** A secondary button on a Settings page is light (decision 0158): `fill-faint` with an inset 0.5px `line` edge. */
const LIGHT_BUTTON_CLASS = [
  "[&_[data-slot=button][data-variant=secondary]]:bg-fill-faint",
  "[&_[data-slot=button][data-variant=secondary]]:shadow-[inset_0_0_0_0.5px_var(--line)]",
  "[&_[data-slot=button][data-variant=secondary]:hover]:bg-fill-regular",
];

/**
 * Content column of a Settings page (decision 0158): at most 640px wide, aligned left, 20px above and 32px at the sides,
 * sections 36px apart. Inside it the primitives draw the open list and secondary buttons are light.
 */
function SettingsPage({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <OpenListContext value>
      <div
        data-slot="settings-page"
        data-layout="settings"
        className={cn(
          "flex w-full max-w-160 flex-col gap-9 px-8 pt-5 pb-8 max-sm:px-4",
          LIGHT_BUTTON_CLASS,
          className,
        )}
        {...props}
      />
    </OpenListContext>
  );
}

interface SettingsSectionProps extends Omit<React.ComponentProps<"section">, "title"> {
  /** Section heading (h2): 14/20 600 `fg` on a Settings page, 13/18 600 elsewhere */
  title: React.ReactNode;
  /** One-line description under the title */
  description?: React.ReactNode;
  /** Actions on the right side of the title row */
  actions?: React.ReactNode;
}

/**
 * Section of a settings page: heading, optional description and actions, then one or more SettingsGroups 10px below.
 * Spacing between sections is handled by the host (`SettingsPage`: 36px); no outer margin here.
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
  const open = React.useContext(OpenListContext);
  return (
    <section
      data-slot="settings-section"
      aria-labelledby={props["aria-label"] !== undefined ? undefined : titleId}
      className={cn("flex flex-col", open ? "gap-2.5" : "gap-2", className)}
      {...props}
    >
      <div className={cn("flex items-center gap-3", !open && "px-3")}>
        <div className={cn("flex min-w-0 flex-1 flex-col", open ? "gap-1" : "gap-0.5")}>
          <h2
            id={titleId}
            className={cn("m-0 font-semibold text-fg", open ? "text-body-lg" : "text-body")}
          >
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

/**
 * Rows of one section. On a Settings page an open list on the page surface, with no background, radius or elevation
 * (decision 0158); elsewhere the inset `surface-group` card at rest elevation (decisions 0056, 0134).
 */
function SettingsGroup({ className, ...props }: React.ComponentProps<"div">) {
  const open = React.useContext(OpenListContext);
  return (
    <div
      data-slot="settings-group"
      className={cn("flex flex-col", !open && INSET_GROUP_CLASS, className)}
      {...props}
    />
  );
}

interface SettingsRowProps extends React.ComponentProps<"div"> {
  /** Left-side label (`body`, regular weight) */
  label: React.ReactNode;
  /** Second line (`label`, `fg-muted`): only what the label does not already say */
  description?: React.ReactNode;
  /** Leading mark on the left of the row, only when it says what kind of thing the row is. Does not express status. */
  leading?: React.ReactNode;
  /** Row layout: `inline` (default, label left + control right) or `stacked` (full-width control below label). */
  layout?: "inline" | "stacked";
  /**
   * ID of the right-side control. When set, renders the label as `<label htmlFor>` and attaches
   * `aria-describedby` for the description (when children is a single control element); when omitted, the right side is display-only.
   */
  htmlFor?: string;
}

/** Line above every row of the open list, the first included, flush with the heading (decision 0158). */
const OPEN_ROW_LINE_CLASS = "border-t-[0.5px] border-line-hair";
/** Inset groups: rows sit 12px in, and every row after the first draws a divider (decisions 0134, 0143). */
const INSET_ROW_LINE_CLASS =
  "px-3 not-first:mx-3 not-first:border-t not-first:border-line-hair not-first:px-0";

/**
 * Settings row. On a Settings page: at least 52px, 10px top and bottom, 16px between content and control, and a 0.5px
 * `line-hair` line above (decision 0158). Elsewhere: at least `--row-comfy` (44px) inside an inset group.
 */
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
  const open = React.useContext(OpenListContext);
  // Description can only attach to a single control element; when children has multiple nodes or a fragment, render as-is without Slot (otherwise Radix Slot throws)
  const describes =
    htmlFor !== undefined &&
    description !== undefined &&
    React.isValidElement(children) &&
    children.type !== React.Fragment;
  const labelNode =
    htmlFor === undefined ? (
      <span className="text-body text-fg">{label}</span>
    ) : (
      <label htmlFor={htmlFor} className="cursor-pointer text-body text-fg">
        {label}
      </label>
    );
  const controlNode = describes ? (
    <Slot.Root aria-describedby={descriptionId}>{children}</Slot.Root>
  ) : (
    children
  );
  const text = (
    <div className="flex min-w-0 flex-1 flex-col gap-0.5">
      {labelNode}
      {description && (
        <span id={descriptionId} className="text-label text-fg-muted">
          {description}
        </span>
      )}
    </div>
  );
  if (layout === "stacked") {
    return (
      <div
        data-slot="settings-row"
        data-layout="stacked"
        className={cn(
          "flex flex-col gap-2.5",
          open ? ["pt-2.5 pb-3", OPEN_ROW_LINE_CLASS] : ["pt-3 pb-4", INSET_ROW_LINE_CLASS],
          className,
        )}
        {...props}
      >
        {text}
        {children !== undefined && <div data-slot="settings-row-control">{controlNode}</div>}
      </div>
    );
  }
  return (
    <div
      data-slot="settings-row"
      className={cn(
        "flex items-center gap-4",
        open
          ? ["min-h-13 py-2.5", OPEN_ROW_LINE_CLASS]
          : ["min-h-row-comfy py-2", INSET_ROW_LINE_CLASS],
        className,
      )}
      {...props}
    >
      {leading !== undefined && <div className="shrink-0">{leading}</div>}
      {text}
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
      <span>{children}</span>
    </RadioGroupPrimitive.Item>
  );
}

export {
  SettingsChoiceCard,
  SettingsChoiceGroup,
  SettingsGroup,
  SettingsPage,
  SettingsRow,
  SettingsSection,
};
export type {
  SettingsChoiceCardProps,
  SettingsChoiceGroupProps,
  SettingsRowProps,
  SettingsSectionProps,
};
