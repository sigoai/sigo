import {
  TASK_RELATION_SIDE_LABELS,
  resolveTaskStatus,
  type TaskRelation,
  type TaskRelationSide,
  type TaskRow,
  type TaskStatusRow,
} from "@sigo/tasks/contract";
import { X } from "lucide-react";

import { cn } from "../../ui/index.ts";
import { DetailPropertyRow } from "./task-detail-properties-parts.tsx";
import { TaskStatusGlyph } from "./task-glyphs.tsx";

export interface TaskRelationFact {
  readonly relation: TaskRelation;
  readonly side: TaskRelationSide;
  readonly other: TaskRow;
}

/** One row for each related Task, the kind before the first of them (DeskTaskDetail, `blocked`). */
export function TaskRelationFacts({
  facts,
  statuses,
  canMutate,
  onOpenTask,
  onRemove,
}: {
  readonly facts: readonly TaskRelationFact[];
  readonly statuses: readonly TaskStatusRow[];
  readonly canMutate: boolean;
  readonly onOpenTask: (task: TaskRow) => void;
  readonly onRemove: (fact: TaskRelationFact) => void;
}) {
  if (facts.length === 0) return null;
  const statusById = new Map(statuses.map((status) => [status.id, status]));
  return (
    <section aria-label="Relations" data-slot="task-relations" className="mt-3.5">
      {facts.map((fact, index) => {
        const { side, other, relation } = fact;
        const kind = TASK_RELATION_SIDE_LABELS[side];
        const name = other.identifier ? `${other.identifier} ${other.title}` : other.title;
        const status = resolveTaskStatus(other.statusId, statusById);
        return (
          <DetailPropertyRow
            key={`${relation.kind}:${other.id}`}
            label={facts[index - 1]?.side === side ? "" : kind}
          >
            <div className="group/relation relative">
              <button
                type="button"
                aria-label={`${kind} ${name}, ${status?.name ?? "Todo"}`}
                onClick={() => onOpenTask(other)}
                className="flex min-h-7 w-full cursor-pointer items-start gap-1 rounded-inner border-0 bg-transparent px-1.5 py-1 text-left text-body text-fg outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus"
              >
                <span aria-hidden="true" className="grid size-5 flex-none place-items-center">
                  <TaskStatusGlyph status={status} statuses={statuses} />
                </span>
                <span className="min-w-0 break-words">{name}</span>
              </button>
              {canMutate && (
                <button
                  type="button"
                  aria-label={`Remove: ${kind} ${name}`}
                  title="Remove"
                  onClick={() => onRemove(fact)}
                  className={cn(
                    "absolute top-0.5 right-0.5 grid size-6 cursor-pointer place-items-center rounded-capsule border-0 bg-surface-card p-0 text-fg-muted opacity-0 outline-none",
                    "group-hover/relation:opacity-100 hover:text-fg focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-line-focus pointer-coarse:opacity-100",
                  )}
                >
                  <X aria-hidden="true" className="size-3" />
                </button>
              )}
            </div>
          </DetailPropertyRow>
        );
      })}
    </section>
  );
}
