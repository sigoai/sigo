import { limitUpdatedNote, limitWindowNote } from "@sigo/conversations/client";
import type { ChatLimits as Limits } from "@sigo/daemon-protocol";

import { useNow } from "./lib/clock.tsx";
import { cn } from "./lib/utils.ts";
import { Popover, PopoverContent, PopoverTrigger } from "./popover.tsx";

const RADIUS = 5.5;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

/** How much of the agent's limits is used (ChatLimits board): words and a ring under the card, all of them on a click. */
export function ChatLimits({
  limits,
  agentName,
}: {
  readonly limits: Limits;
  readonly agentName: string;
}) {
  const now = useNow(true, "minute");
  const { groups, line, usedPercent, usedUp, fromAnother } = limits;
  const windows = groups.flatMap((group) => group.windows);
  const label = windows
    .flatMap(({ name, usedPercent: used }) => (used === undefined ? [] : [`${name} ${used}%`]))
    .join(", ");
  return (
    <Popover>
      <PopoverTrigger
        aria-label={`Limits: ${label || line}`}
        className={cn(
          "flex h-7 min-w-7 flex-none cursor-pointer items-center justify-center gap-1.5 rounded-capsule border-0 bg-transparent px-1.75 text-label tabular-nums outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus data-[state=open]:bg-fill-hover",
          usedUp ? "text-danger" : "text-fg-muted",
        )}
      >
        {line}
        {usedPercent !== undefined && (
          <svg viewBox="0 0 14 14" fill="none" aria-hidden="true" className="size-3.5 flex-none">
            <circle cx="7" cy="7" r={RADIUS} className="stroke-fill-strong" strokeWidth="2" />
            <circle
              cx="7"
              cy="7"
              r={RADIUS}
              className={usedUp ? "stroke-danger" : "stroke-fg"}
              strokeWidth="2"
              strokeLinecap="round"
              strokeDasharray={`${(CIRCUMFERENCE * Math.min(usedPercent, 100)) / 100} ${CIRCUMFERENCE}`}
              transform="rotate(-90 7 7)"
            />
          </svg>
        )}
      </PopoverTrigger>
      <PopoverContent
        aria-label="Limits"
        side="top"
        align="end"
        className="flex w-70 flex-col gap-3 px-4 pt-3 pb-3.5 text-body"
      >
        <div className="flex items-baseline gap-2">
          <span className="flex-1 font-medium">Limits</span>
          <span className="text-label text-fg-subtle">{limitUpdatedNote(limits, now)}</span>
        </div>
        {groups.map((group) => (
          <div key={group.name} className="flex flex-col gap-3">
            {group.name && <span className="font-medium">{group.name}</span>}
            {group.windows.map((window) => {
              const { name, usedPercent: used, paidCredits } = window;
              return (
                <div key={name} className="flex flex-col gap-1.5">
                  <div className="flex items-baseline gap-2">
                    <span className="flex-none">{name}</span>
                    <span className="min-w-0 flex-1 text-label text-fg-subtle">
                      {limitWindowNote(window, now)}
                    </span>
                    {used !== undefined && (
                      <span className="flex-none tabular-nums">{`${used}%`}</span>
                    )}
                  </div>
                  {used !== undefined && (
                    <div className="h-1 overflow-hidden rounded-capsule bg-fill-strong">
                      <div
                        className={cn(
                          "h-full rounded-capsule",
                          used >= 100 && !paidCredits ? "bg-danger" : "bg-fg-muted",
                        )}
                        style={{ width: `${Math.min(used, 100)}%` }}
                      />
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        ))}
        {fromAnother && (
          <p className="m-0 text-label text-fg-subtle">
            {`This ${agentName} was started outside Sigo, so it does not report its limits here.`}
          </p>
        )}
      </PopoverContent>
    </Popover>
  );
}
