import type * as React from "react";

import { cn } from "../lib/utils.ts";

interface PageHeaderProps extends Omit<React.ComponentProps<"header">, "title"> {
  /** Page title: rendered as the page's sole h1 (`title-lg` 600) */
  title: React.ReactNode;
  /** Leading avatar / icon to the left of the title */
  leading?: React.ReactNode;
  /** Small secondary line beneath the title (`label` muted color) */
  subtitle?: React.ReactNode;
  /** Actions on the right side of the title row (Button / icon button) */
  actions?: React.ReactNode;
  /** Secondary row below the title row: tabs / FilterBar / search */
  toolbar?: React.ReactNode;
}

/**
 * Page header: title row height `--page-header-h`, left inset `--page-x`, bottom border;
 * optional secondary row for tabs / FilterBar.
 */
function PageHeader({
  title,
  leading,
  subtitle,
  actions,
  toolbar,
  className,
  ...props
}: PageHeaderProps) {
  return (
    <header data-slot="page-header" className={cn("flex flex-col", className)} {...props}>
      <div className="flex h-page-header-h shrink-0 items-center gap-2 border-b border-line pr-panel-p pl-page-x">
        {leading && (
          <span data-slot="page-header-leading" className="mr-1 flex shrink-0 items-center">
            {leading}
          </span>
        )}
        <div className="flex min-w-0 flex-1 flex-col justify-center">
          <h1 className="truncate text-title-lg font-semibold text-fg">{title}</h1>
          {subtitle && (
            <p data-slot="page-header-subtitle" className="truncate text-label text-fg-muted">
              {subtitle}
            </p>
          )}
        </div>
        {actions && (
          <div data-slot="page-header-actions" className="flex shrink-0 items-center gap-2">
            {actions}
          </div>
        )}
      </div>
      {toolbar && (
        <div
          data-slot="page-header-toolbar"
          className="flex h-page-header-h shrink-0 items-center gap-2 px-page-x"
        >
          {toolbar}
        </div>
      )}
    </header>
  );
}

export { PageHeader };
export type { PageHeaderProps };
