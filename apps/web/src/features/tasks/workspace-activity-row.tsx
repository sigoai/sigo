import type { ReactNode } from "react";

import { formatTaskUpdatedTime } from "./task-glyphs.tsx";

export function WorkspaceActivityRow({
  children,
  createdAt,
  eventKind,
  marker,
  now,
  slot,
}: {
  readonly children: ReactNode;
  readonly createdAt: number;
  readonly eventKind: string;
  readonly marker: ReactNode;
  readonly now: number;
  readonly slot: string;
}) {
  return (
    <li data-slot={slot} data-event-kind={eventKind} className="flex items-start gap-2.5">
      {marker}
      <div className="min-w-0 flex-1 text-body leading-4.5 wrap-break-word text-fg">
        {children}
        <span className="block flex-none text-label leading-4.5 text-fg-subtle tabular-nums">
          {formatTaskUpdatedTime(createdAt, now)}
        </span>
      </div>
    </li>
  );
}
