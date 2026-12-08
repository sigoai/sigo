import * as React from "react";

import { cn } from "../lib/utils.ts";

interface PanelProps extends Omit<React.ComponentProps<"section">, "title"> {
  /** Header bar title (`title` 600, h2); omits header bar when undefined */
  title?: React.ReactNode;
  /** Actions on the right side of the header bar */
  actions?: React.ReactNode;
  /** Remove `--panel-p` body padding for self-padded content like DataTable / lists */
  flush?: boolean;
  bodyClassName?: string;
}

/**
 * Panel: `--surface-card` background, `container` radius, border; optional `--row-comfy` header bar with bottom border,
 * and `--panel-p` body padding. Exposed as a landmark region named by its title when present.
 */
function Panel({
  title,
  actions,
  flush = false,
  className,
  bodyClassName,
  children,
  ...props
}: PanelProps) {
  const titleId = React.useId();
  const hasHeader = title !== undefined;
  return (
    <section
      data-slot="panel"
      aria-labelledby={hasHeader ? titleId : undefined}
      className={cn(
        "flex min-w-0 flex-col overflow-hidden rounded-card border border-line bg-surface-card",
        className,
      )}
      {...props}
    >
      {hasHeader && (
        <div
          data-slot="panel-header"
          className="flex h-row-comfy shrink-0 items-center gap-2 border-b border-line px-panel-p"
        >
          <h2 id={titleId} className="min-w-0 flex-1 truncate text-title font-semibold text-fg">
            {title}
          </h2>
          {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
        </div>
      )}
      <div
        data-slot="panel-body"
        className={cn("flex min-h-0 flex-1 flex-col", !flush && "p-panel-p", bodyClassName)}
      >
        {children}
      </div>
    </section>
  );
}

export { Panel };
export type { PanelProps };
