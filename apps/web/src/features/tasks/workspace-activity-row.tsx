import type { ReactNode } from "react";

import { cn } from "../../ui/index.ts";
import { formatTaskUpdatedTime } from "./task-glyphs.tsx";

export function WorkspaceActivityRow({
  children,
  createdAt,
  eventKind,
  marker,
  now,
  slot,
  stacked = false,
}: {
  readonly children: ReactNode;
  readonly createdAt: number;
  readonly eventKind: string;
  readonly marker: ReactNode;
  readonly now: number;
  readonly slot: string;
  readonly stacked?: boolean;
}) {
  const time = (
    <span
      className={cn(
        "flex-none text-label text-fg-subtle tabular-nums",
        stacked ? "block leading-4.5" : "leading-5",
      )}
    >
      {formatTaskUpdatedTime(createdAt, now)}
    </span>
  );
  return (
    <li data-slot={slot} data-event-kind={eventKind} className="flex items-start gap-2.5">
      {marker}
      {stacked ? (
        <div className="min-w-0 flex-1 text-body leading-4.5 wrap-break-word text-fg">
          {children}
          {time}
        </div>
      ) : (
        <>
          {children}
          {time}
        </>
      )}
    </li>
  );
}
