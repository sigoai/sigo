import { Calendar } from "lucide-react";

import { cn } from "../../ui/index.ts";
import { LIST_ROW_ROOM } from "./task-list-items.ts";

/** The due date of a list row for someone who cannot change it. */
export function TaskDueBadge({
  text,
  overdue,
}: {
  readonly text: string;
  readonly overdue: boolean;
}) {
  return (
    <span
      title="Due date"
      className={cn(
        LIST_ROW_ROOM.dueDate,
        "inline-flex h-5 flex-none items-center gap-1 px-1 text-label",
        overdue ? "text-status-attention" : "text-fg-muted",
      )}
    >
      <Calendar aria-hidden="true" className="size-3" />
      <span>{text}</span>
    </span>
  );
}
