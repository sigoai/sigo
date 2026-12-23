import type { ComponentProps, ReactNode } from "react";

import { cn } from "../../ui/index.ts";

/**
 * Row inside a Bot settings group (DeskBotChat `settingsRow`, decision 0134): 44px minimum, taller
 * with a second line. Pair with `INSET_GROUP_DIVIDER_CLASS` on every row after the first.
 */
export const BOT_SETTINGS_ROW_CLASS =
  "flex min-h-row-comfy w-full items-center gap-2.5 px-3 py-1.75 text-left text-body text-fg";

/** A whole row that is one button (Add provider, a disclosure). */
export const BOT_SETTINGS_ROW_BUTTON_CLASS = cn(
  BOT_SETTINGS_ROW_CLASS,
  "cursor-pointer border-0 bg-transparent transition-colors outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:ring-inset disabled:cursor-default",
);

/** Quiet text action at the end of a row (`Add routine`, `Connect`, `Move…`); never a pill. */
export const BOT_SETTINGS_TEXT_ACTION_CLASS =
  "-mr-1.5 inline-flex h-row-dense flex-none cursor-pointer items-center rounded-inner border-0 bg-transparent px-1.5 text-body font-medium whitespace-nowrap text-fg-muted no-underline transition-colors outline-none hover:bg-fill-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus disabled:cursor-default disabled:opacity-50";

/** The one action that fixes a row that is not ready (`Sign in`, `Install guide`, `Replace key`). */
export const BOT_SETTINGS_FIX_ACTION_CLASS = cn(
  BOT_SETTINGS_TEXT_ACTION_CLASS,
  "text-accent underline underline-offset-2 hover:text-accent",
);

/** Quiet value menu at the end of a row (DeskBotChat `valueBtn`, decision 0137): the value, then an up-down chevron. */
export const BOT_SETTINGS_VALUE_MENU_CLASS =
  "-mr-1.5 inline-flex h-7 max-w-3/5 min-w-0 flex-none cursor-pointer items-center gap-1.5 rounded-inner border-0 bg-transparent pr-1.5 pl-2 text-body whitespace-nowrap text-fg transition-colors outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus disabled:cursor-default disabled:text-fg-disabled disabled:hover:bg-transparent";

/** Text input, select or textarea in a Bot settings form (decision 0137): 30px, inner radius, hairline ring. */
export const BOT_SETTINGS_INPUT_CLASS =
  "h-7.5 w-full min-w-0 rounded-inner border-0 bg-surface-popover px-2.5 text-body text-fg ring-1 ring-line-hair outline-none placeholder:text-fg-subtle focus-visible:ring-2 focus-visible:ring-line-focus disabled:opacity-50";

/** Visible label above a Bot settings form field (decision 0137); placeholders never stand in for labels. */
export const BOT_SETTINGS_FIELD_LABEL_CLASS = "text-label font-medium text-fg-muted";

/** Title and optional second line of a Bot settings row. */
export function BotSettingsRowText({
  title,
  sub,
}: {
  readonly title: ReactNode;
  readonly sub?: ReactNode;
}) {
  return (
    <span className="flex min-w-0 flex-1 flex-col">
      <span className="truncate text-body text-fg">{title}</span>
      {sub !== undefined && (
        <span className="flex min-w-0 items-center gap-1.25 truncate text-label text-fg-muted">
          {sub}
        </span>
      )}
    </span>
  );
}

/**
 * One Bot settings section (DeskBotChat `panel=settings`): a 13px semibold label with an optional
 * action, an optional one-line description, then its group(s) 8px below.
 */
export function BotSettingsSection({
  label,
  count,
  description,
  action,
  className,
  children,
  ...props
}: Omit<ComponentProps<"section">, "aria-label"> & {
  readonly label: string;
  /** Item count after the label in `fg-subtle` ("Skills 6"). */
  readonly count?: number | undefined;
  readonly description?: ReactNode;
  readonly action?: ReactNode;
}) {
  return (
    <section aria-label={label} className={cn("flex flex-col", className)} {...props}>
      <div className="flex min-h-4.5 items-center justify-between gap-2 px-1">
        <h3 className="m-0 text-body font-semibold text-fg">
          {count === undefined ? (
            label
          ) : (
            <>
              {label} <span className="font-normal text-fg-subtle">{count}</span>
            </>
          )}
        </h3>
        {action}
      </div>
      {description !== undefined && (
        <p className="m-0 mt-0.5 px-1 text-label text-fg-subtle">{description}</p>
      )}
      <div className="mt-2 flex flex-col gap-2">{children}</div>
    </section>
  );
}
