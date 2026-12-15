import type { TaskStatusCategory } from "@sigo/tasks/contract";
import { ChevronDown, ChevronRight } from "lucide-react";

import { TaskStatusGlyph } from "./task-glyphs.tsx";
import type { VirtualListItem } from "./task-list-items.ts";
import { TaskProjectLabel } from "./task-project-picker.tsx";

export function TaskListGroupHeader({
  item,
  onToggleClosed,
}: {
  readonly item: Exclude<VirtualListItem, { kind: "task" }>;
  readonly onToggleClosed: (category: TaskStatusCategory) => void;
}) {
  if (item.kind === "project-header")
    return (
      <h2
        data-slot="task-project-group"
        className="m-0 flex h-8 items-center gap-2.5 rounded-row bg-fill-faint px-3 text-body font-semibold text-fg"
      >
        <TaskProjectLabel project={item.project} />
        <span className="font-normal text-fg-subtle tabular-nums">{String(item.count)}</span>
      </h2>
    );
  if (item.kind === "open-header")
    return (
      <div className="pt-2 pb-0.5 first:pt-0">
        <h2
          data-slot="task-group-header"
          data-category={item.group.category}
          className="m-0 flex h-8 items-center gap-2.5 rounded-row bg-fill-faint px-3 text-body font-semibold text-fg"
        >
          <TaskStatusGlyph category={item.group.category} />
          <span>{item.group.label}</span>
          <span className="font-normal text-fg-subtle tabular-nums">
            {String(item.group.count)}
          </span>
        </h2>
      </div>
    );
  return (
    <div className="pt-1 pb-0.5">
      <button
        type="button"
        data-slot="task-folded-group"
        data-category={item.group.category}
        aria-expanded={item.expanded}
        onClick={() => onToggleClosed(item.group.category)}
        className="flex h-8 w-full cursor-pointer items-center gap-2.5 rounded-row border-0 bg-transparent px-3 text-left text-body text-fg-muted outline-none hover:bg-fill-faint focus-visible:ring-2 focus-visible:ring-line-focus"
      >
        <TaskStatusGlyph category={item.group.category} />
        <span className="font-semibold">{item.group.label}</span>
        <span className="text-fg-subtle tabular-nums">{String(item.group.count)}</span>
        {item.expanded ? (
          <ChevronDown aria-hidden="true" className="size-3 text-fg-subtle" />
        ) : (
          <ChevronRight aria-hidden="true" className="size-3 text-fg-subtle" />
        )}
      </button>
    </div>
  );
}
