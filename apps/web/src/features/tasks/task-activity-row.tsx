import type { TaskActivityEntry } from "@sigo/tasks/contract";
import type { ReactNode } from "react";

import { formatTaskUpdatedTime } from "./task-glyphs.tsx";

/** One line of the Activity of a Task: a mark, what happened, and when. */
export function TaskActivityRow({
  event,
  mark,
  now,
  children,
}: {
  readonly event: TaskActivityEntry;
  readonly mark: ReactNode;
  readonly now: number;
  readonly children: ReactNode;
}) {
  return (
    <li
      data-slot="task-activity-row"
      data-event-kind={event.kind}
      className="flex items-start gap-2.5 py-1.25"
    >
      {mark}
      {children}
      <span className="flex-none text-label leading-5 text-fg-subtle tabular-nums">
        {formatTaskUpdatedTime(event.createdAt, now)}
      </span>
    </li>
  );
}

/** Stands where the letter of a person would, for what is not about one. */
export function TaskActivityGlyph({ children }: { readonly children: ReactNode }) {
  return (
    <span aria-hidden="true" className="grid size-4.5 flex-none place-items-center text-fg-subtle">
      {children}
    </span>
  );
}
