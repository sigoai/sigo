import { ChevronRight } from "lucide-react";
import { useState } from "react";
import type * as React from "react";

import { cn } from "./lib/utils.ts";

/** The small halftone mark (decision 0042) at 24 units: 21 S dots `[x, y, r, t]`, `t` their place along the stroke, and the 20-dot ring (`t` = -1). */
const MARK_DOTS = [
  [8.1, 5.245, 1.05, 0.266],
  [10.7, 5.245, 1.05, 0.212],
  [13.3, 5.245, 1.05, 0.121],
  [15.9, 5.245, 1.05, 0.067],
  [6.8, 7.497, 1.05, 0.321],
  [9.4, 7.497, 1.05, 0.309],
  [14.6, 7.497, 1.05, 0.024],
  [17.2, 7.497, 1.05, 0.012],
  [8.1, 9.748, 1.05, 0.376],
  [9.4, 12, 1.05, 1],
  [12, 12, 1.05, 0.5],
  [14.6, 12, 1.05, 0.562],
  [15.9, 14.252, 1.05, 0.624],
  [6.8, 16.503, 1.05, 0.988],
  [9.4, 16.503, 1.05, 0.976],
  [14.6, 16.503, 1.05, 0.691],
  [17.2, 16.503, 1.05, 0.679],
  [8.1, 18.755, 1.05, 0.933],
  [10.7, 18.755, 1.05, 0.879],
  [13.3, 18.755, 1.05, 0.788],
  [15.9, 18.755, 1.05, 0.734],
  [22.5, 12, 0.75, -1],
  [21.986, 15.245, 0.75, -1],
  [20.495, 18.172, 0.75, -1],
  [18.172, 20.495, 0.75, -1],
  [15.245, 21.986, 0.75, -1],
  [12, 22.5, 0.75, -1],
  [8.755, 21.986, 0.75, -1],
  [5.828, 20.495, 0.75, -1],
  [3.505, 18.172, 0.75, -1],
  [2.014, 15.245, 0.75, -1],
  [1.5, 12, 0.75, -1],
  [2.014, 8.755, 0.75, -1],
  [3.505, 5.828, 0.75, -1],
  [5.828, 3.505, 0.75, -1],
  [8.755, 2.014, 0.75, -1],
  [12, 1.5, 0.75, -1],
  [15.245, 2.014, 0.75, -1],
  [18.172, 3.505, 0.75, -1],
  [20.495, 5.828, 0.75, -1],
  [21.986, 8.755, 0.75, -1],
] as const;

/** Where the bright stretch stands in the still frame: just past the middle of the stroke (ChatThread board). */
const STILL_HEAD = 0.63;

/** A dot's opacity in the still frame: bright just behind the head, dimmer further back, the rest and the ring at 35%. */
function stillOpacity(t: number): number {
  const behind = STILL_HEAD - t;
  if (t < 0 || behind < 0) return 0.35;
  return behind < 0.15 ? 1 : behind < 0.4 ? 0.7 : 0.35;
}

/** The Sigo mark tracing its S while the agent works (decision 0117); the still frame under reduced motion. */
function WorkingMark() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className="size-4 flex-none text-accent">
      {MARK_DOTS.map(([x, y, r, t]) => (
        <circle
          key={`${x},${y}`}
          cx={x}
          cy={y}
          r={r}
          fill="currentColor"
          className={t >= 0 ? "chat-mark-dot" : undefined}
          style={{ opacity: stillOpacity(t), ...(t >= 0 && { "--mark-t": t }) }}
        />
      ))}
    </svg>
  );
}

/**
 * The live row (decisions 0117, 0119, 0120): the stream's last row while the agent works. The Sigo mark, what the agent
 * is doing now, then the elapsed time and how many subagents run; the turn's calls so far open under it, as the stream
 * shows only the agent's text meanwhile.
 */
export function ChatWorkingLine({
  step,
  detail,
  agents = 0,
  defaultOpen = false,
  children,
}: {
  step: string;
  detail: string;
  /** How many subagents run. */
  agents?: number | undefined;
  /** Starts with the calls shown (gallery states). */
  defaultOpen?: boolean | undefined;
  /** The turn's calls so far, as the stream draws them; the row opens to them. */
  children?: React.ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const facts = [detail, agents > 0 && `${agents} ${agents === 1 ? "agent" : "agents"}`]
    .filter(Boolean)
    .join(" · ");
  const line = (
    <>
      <WorkingMark />
      <span className="chat-shimmer min-w-0 truncate">{step}</span>
      <span className="flex-none text-fg-subtle tabular-nums">{facts}</span>
    </>
  );
  const row = "flex h-7 items-center gap-1.5 rounded-row px-2 text-left text-fg-muted";
  return (
    <section aria-label="Running" className="-mx-2 text-label leading-4">
      {children ? (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className={cn(
            row,
            "w-full cursor-pointer border-0 bg-transparent hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none",
          )}
        >
          {line}
          <ChevronRight
            aria-hidden="true"
            strokeWidth={2}
            className={cn("size-2.5 flex-none text-fg-subtle", open && "rotate-90")}
          />
        </button>
      ) : (
        <div className={row}>{line}</div>
      )}
      {open && children && (
        <div className="flex flex-col gap-1.5 px-2 pt-1.5 text-body-lg leading-5.5">{children}</div>
      )}
    </section>
  );
}
