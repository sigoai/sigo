import { useEffect, useState } from "react";
import type * as React from "react";

import { statusPings } from "./lib/status-pings.ts";
import { cn } from "./lib/utils.ts";

/** Four agent states for a terminal: Needs you / In progress / Done / Idle. */
type Status = "attention" | "active" | "done" | "idle";

// Status colors are read only from this table; platform palettes live in token modes.
const TONE = {
  attention: "text-status-attention",
  active: "text-status-active",
  done: "text-status-done",
  idle: "text-status-idle",
} satisfies Record<Status, string>;

const LABEL = {
  attention: "Needs you",
  active: "In progress",
  done: "Done",
  idle: "Idle",
} satisfies Record<Status, string>;

const TONE_PREFIX = "text-";

/** Design token name of a status color (for surfaces drawn outside CSS, e.g. natively drawn pane title bars, SIGO-529): the `TONE` class without its `text-` prefix. */
function statusToken(status: Status): string {
  return TONE[status].slice(TONE_PREFIX.length);
}

/** Text color class for a status; shared by dots and badges using `bg-current`. */
function statusTone(status: Status) {
  return TONE[status];
}

/** Display label for a status (used in Inbox group headers, etc.). */
function statusLabel(status: Status) {
  return LABEL[status];
}

interface StatusDotProps extends Omit<React.ComponentProps<"span">, "children"> {
  status: Status;
  /**
   * `glyph`: uniform 6px solid circle in Inbox rows and PaneCard headers (red for Needs you, amber-yellow for In progress, green for Done, omitted for Idle);
   * `dot`: 6px solid dot (tabs, worktrees, computer online/offline indicators — renders Idle as well).
   */
  variant?: "glyph" | "dot";
  /**
   * Identity of the terminal or agent this glyph shows. Tracks status for the three-pulse animation across surfaces so Tab revisits
   * with an unchanged status do not replay it (ADR-0049). Unkeyed glyphs ping when mounted In progress.
   */
  pingKey?: string | undefined;
  /** Loop the In progress ripple in the Inbox sidebar. Other glyphs play three pulses. */
  loopPing?: boolean;
}

/** Status indicator: purely decorative; screen readers rely on the enclosing group or StatusLabel. */
function StatusDot({
  status,
  variant = "glyph",
  pingKey,
  loopPing = false,
  className,
  ...props
}: StatusDotProps) {
  useEffect(() => {
    // A looping Inbox glyph can re-arm the pane's pulse when the terminal leaves In progress.
    // The pane consumes that pulse when it displays In progress.
    if (pingKey !== undefined && variant === "glyph" && (!loopPing || status !== "active"))
      statusPings.seen(pingKey, status);
  }, [pingKey, status, variant, loopPing]);
  if (variant === "dot")
    return (
      <span
        data-slot="status-dot"
        data-tone={status}
        aria-hidden="true"
        className={cn("size-[6px] flex-none rounded-capsule bg-current", TONE[status], className)}
        {...props}
      />
    );
  if (status === "idle") return null;
  return (
    <span
      data-slot="status-dot"
      data-tone={status}
      aria-hidden="true"
      className={cn("grid h-4.5 w-4 flex-none place-items-center", TONE[status], className)}
      {...props}
    >
      {status === "active" ? (
        <ActiveGlyph key={pingKey} pingKey={pingKey} loopPing={loopPing} />
      ) : (
        <span data-chrome-paint="" className="size-[6px] rounded-capsule bg-current" />
      )}
    </span>
  );
}

/**
 * In progress: solid amber-yellow dot with a concentric wave. Reduce Motion hides the wave and keeps the solid dot.
 * `data-chrome-paint` marks the static dot for canvas-painted pane title bars (SIGO-303 / SIGO-529).
 */
function ActiveGlyph({ pingKey, loopPing }: { pingKey: string | undefined; loopPing: boolean }) {
  // Decided once per mount, before the dot reports In progress as seen.
  const [ping] = useState(() => pingKey === undefined || statusPings.shouldPing(pingKey));
  return (
    <span className="relative grid size-[6px] place-items-center">
      {(loopPing || ping) && (
        <span
          data-slot="status-ping"
          data-loop={loopPing || undefined}
          className="animate-status-ping absolute inset-0 rounded-capsule bg-current motion-reduce:hidden"
        />
      )}
      <span data-chrome-paint="" className="relative size-[6px] rounded-capsule bg-current" />
    </span>
  );
}

interface StatusLabelProps extends React.ComponentProps<"span"> {
  status: Status;
}

/** Status text: defaults to the status display label, or custom `children` (still colored by status). */
function StatusLabel({ status, className, children, ...props }: StatusLabelProps) {
  return (
    <span
      data-slot="status-label"
      data-tone={status}
      className={cn(TONE[status], className)}
      {...props}
    >
      {children ?? LABEL[status]}
    </span>
  );
}

export { StatusDot, StatusLabel, statusLabel, statusTone, statusToken };
export type { Status, StatusDotProps, StatusLabelProps };
