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

/** Design token name of a status color (for surfaces drawn outside CSS, e.g. natively drawn pane title bars, SIGO-529). */
const TOKEN = {
  attention: "status-attention",
  active: "status-active",
  done: "status-done",
  idle: "status-idle",
} satisfies Record<Status, string>;

function statusToken(status: Status) {
  return TOKEN[status];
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
   * `glyph`: uniform 6px solid circle in Inbox rows and PaneCard headers (red for Needs you, amber-yellow with a 3-pulse concentric ping wave on entering In progress, green for Done, omitted for Idle);
   * `dot`: 6px solid dot (tabs, worktrees, computer online/offline indicators — renders Idle as well).
   */
  variant?: "glyph" | "dot";
  /**
   * Identity of the terminal or agent this dot shows (glyph only): its In progress ping then plays only on entering In progress or on its
   * first appearance in this window, not again when the dot remounts with an unchanged status (Tab revisits, ADR-0047). Unkeyed dots ping
   * whenever their In progress glyph mounts.
   */
  pingKey?: string | undefined;
}

/** Status indicator: purely decorative; screen readers rely on the enclosing group or StatusLabel. */
function StatusDot({ status, variant = "glyph", pingKey, className, ...props }: StatusDotProps) {
  useEffect(() => {
    if (pingKey !== undefined && variant === "glyph") statusPings.seen(pingKey, status);
  }, [pingKey, status, variant]);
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
        <ActiveGlyph key={pingKey} pingKey={pingKey} />
      ) : (
        <span data-chrome-paint="" className="size-[6px] rounded-capsule bg-current" />
      )}
    </span>
  );
}

/**
 * In progress: 6px solid amber-yellow dot with a concentric 6px -> ~15.6px ping wave that pulses 3 times when this glyph mounts on
 * entering In progress (or on the terminal's first appearance) and then rests invisible (ADR-0047); a keyed glyph remounting with an
 * unchanged status renders no wave. Reduce Motion hides the wave and keeps the solid dot. `data-chrome-paint` marks static ink a single
 * canvas may paint (pane title bars, SIGO-303 / SIGO-529); the ping animation stays in the DOM.
 */
function ActiveGlyph({ pingKey }: { pingKey: string | undefined }) {
  // Decided once per mount, before the dot reports In progress as seen.
  const [ping] = useState(() => pingKey === undefined || statusPings.shouldPing(pingKey));
  return (
    <span className="relative grid size-[6px] place-items-center">
      {ping && (
        <span
          data-slot="status-ping"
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
