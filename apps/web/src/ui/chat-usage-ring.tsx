import { cn } from "./lib/utils.ts";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "./tooltip.tsx";

// The agent's usage under the Chat composer (decision 0119 §1, ADR-0053): a ring filled to the window that is furthest
// used, and on hover or focus a card with each window.

/** One window of the agent's limits, worded for display. */
interface ChatUsageWindow {
  /** `5-hour limit`. */
  readonly name: string;
  /** `5-hour`, for the ring's accessible name. */
  readonly short: string;
  /** From 0 to 100. */
  readonly usedPercent: number;
  /** `Resets 3:40 PM`; absent when the agent gave no time. */
  readonly resets?: string | undefined;
}

interface ChatUsage {
  /** `Updated 2 min ago`. */
  readonly updated: string;
  readonly windows: readonly ChatUsageWindow[];
}

const RADIUS = 5.5;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

function ChatUsageRing({ usage }: { usage: ChatUsage }) {
  const used = Math.max(...usage.windows.map((window) => window.usedPercent));
  const full = used >= 100;
  const label = `Usage: ${usage.windows
    .map((window) => `${window.short} ${Math.round(window.usedPercent)}%`)
    .join(", ")}`;
  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            aria-label={label}
            className="grid size-7 flex-none cursor-default place-items-center rounded-capsule border-0 bg-transparent p-0 outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus data-[state=delayed-open]:bg-fill-hover data-[state=instant-open]:bg-fill-hover"
          >
            <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
              <circle cx="7" cy="7" r={RADIUS} className="stroke-line" strokeWidth="2" />
              <circle
                cx="7"
                cy="7"
                r={RADIUS}
                className={full ? "stroke-danger" : "stroke-fg-muted"}
                strokeWidth="2"
                strokeDasharray={`${(CIRCUMFERENCE * Math.min(used, 100)) / 100} ${CIRCUMFERENCE}`}
                transform="rotate(-90 7 7)"
              />
            </svg>
          </button>
        </TooltipTrigger>
        <TooltipContent
          side="top"
          align="end"
          sideOffset={6}
          showArrow={false}
          className="flex w-65 flex-col gap-2.5 border-0 bg-surface-popover px-3 pt-2.5 pb-3 text-label text-fg-on-popover ring-[0.5px] ring-line-overlay"
        >
          <div className="flex items-baseline gap-2">
            <span className="flex-1 font-medium">Usage</span>
            <span className="text-caption text-fg-subtle">{usage.updated}</span>
          </div>
          {usage.windows.map((window) => (
            <div key={window.name} className="flex flex-col gap-1">
              <div className="flex items-baseline gap-2">
                <span className="flex-1">{window.name}</span>
                <span className="tabular-nums">{Math.round(window.usedPercent)}%</span>
              </div>
              <div className="h-1 overflow-hidden rounded-capsule bg-fill-regular">
                <div
                  className={cn(
                    "h-full rounded-capsule",
                    window.usedPercent >= 100 ? "bg-danger" : "bg-fg-muted",
                  )}
                  style={{ width: `${Math.min(window.usedPercent, 100)}%` }}
                />
              </div>
              {window.resets && (
                <span className="text-caption text-fg-subtle">{window.resets}</span>
              )}
            </div>
          ))}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

export { ChatUsageRing };
export type { ChatUsage, ChatUsageWindow };
