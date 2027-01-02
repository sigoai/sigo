import {
  isStatusCategoryClosed,
  TASK_RELATION_SIDES,
  TASK_RELATION_SIDE_LABELS,
  resolveTaskStatus,
  type TaskRelation,
  type TaskRelationSide,
  type TaskRow,
  type TaskStatusRow,
} from "@sigo/tasks/contract";
import { X } from "lucide-react";
import { useState } from "react";

import { cn } from "../../ui/index.ts";
import { TaskStatusGlyph } from "./task-glyphs.tsx";

export interface TaskRelationFact {
  readonly relation: TaskRelation;
  readonly side: TaskRelationSide;
  readonly other: TaskRow;
}

/** How many of a kind are shown before they fold. One more is shown too: `1 more` would take the same line. */
const SHOWN_FACTS = 3;

interface TaskRelationFactsProps {
  readonly facts: readonly TaskRelationFact[];
  readonly statuses: readonly TaskStatusRow[];
  readonly canMutate: boolean;
  readonly onOpenTask: (task: TaskRow) => void;
  readonly onRemove: (fact: TaskRelationFact) => void;
}

/** The related Tasks by kind, a line for each (DeskTaskDetail board, `blocked`, decision 0273). */
export function TaskRelationFacts({ facts, ...props }: TaskRelationFactsProps) {
  if (facts.length === 0) return null;
  return (
    <section aria-label="Relations" data-slot="task-relations">
      {TASK_RELATION_SIDES.map((side) => {
        const ofKind = facts.filter((fact) => fact.side === side);
        return (
          ofKind.length > 0 && <RelationGroup key={side} side={side} facts={ofKind} {...props} />
        );
      })}
    </section>
  );
}

function RelationGroup({
  side,
  facts,
  statuses,
  canMutate,
  onOpenTask,
  onRemove,
}: TaskRelationFactsProps & { readonly side: TaskRelationSide }) {
  const [showsAll, setShowsAll] = useState(false);
  const statusById = new Map(statuses.map((status) => [status.id, status]));
  const kind = TASK_RELATION_SIDE_LABELS[side];
  // What is unfinished comes first, each part in the order the relations were made.
  const ordered = facts
    .map((fact) => {
      const status = resolveTaskStatus(fact.other.statusId, statusById);
      return { fact, status, isOver: !!status && isStatusCategoryClosed(status.category) };
    })
    .toSorted((left, right) => Number(left.isOver) - Number(right.isOver));
  const folds = ordered.length > SHOWN_FACTS + 1;
  const shown = folds && !showsAll ? ordered.slice(0, SHOWN_FACTS) : ordered;
  return (
    <section aria-label={kind} className="mt-4">
      <h2 className="m-0 mb-0.5 text-label leading-5 font-normal text-fg-subtle">
        {kind}
        {facts.length > 1 && <span className="ml-1.5 tabular-nums">{facts.length}</span>}
      </h2>
      <ul className="m-0 -mx-2 list-none p-0">
        {shown.map(({ fact, status }) => {
          const { other, relation } = fact;
          const name = other.identifier ? `${other.identifier} ${other.title}` : other.title;
          return (
            <li key={`${relation.kind}:${other.id}`} className="group/relation relative">
              <button
                type="button"
                aria-label={`${kind} ${name}, ${status?.name ?? "Todo"}`}
                title={name}
                onClick={() => onOpenTask(other)}
                className={cn(
                  "flex h-7 w-full min-w-0 cursor-pointer items-center gap-2 rounded-row border-0 bg-transparent px-2 text-left text-body text-fg outline-none group-hover/relation:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus",
                  canMutate &&
                    "group-focus-within/relation:pr-7.5 group-hover/relation:pr-7.5 pointer-coarse:pr-7.5",
                )}
              >
                <span aria-hidden="true" className="grid size-3.5 flex-none place-items-center">
                  <TaskStatusGlyph status={status} statuses={statuses} />
                </span>
                {other.identifier && (
                  <span className="flex-none text-label text-fg-subtle tabular-nums">
                    {other.identifier}
                  </span>
                )}
                <span className="min-w-0 truncate">{other.title}</span>
              </button>
              {canMutate && (
                <button
                  type="button"
                  aria-label={`Remove: ${kind} ${name}`}
                  title="Remove"
                  onClick={() => onRemove(fact)}
                  className="absolute top-0.5 right-0.5 grid size-6 cursor-pointer place-items-center rounded-capsule border-0 bg-transparent p-0 text-fg-muted opacity-0 outline-none group-hover/relation:opacity-100 hover:text-fg focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-line-focus pointer-coarse:opacity-100"
                >
                  <X aria-hidden="true" className="size-3" />
                </button>
              )}
            </li>
          );
        })}
      </ul>
      {folds && (
        <button
          type="button"
          aria-expanded={showsAll}
          aria-label={
            showsAll ? `Show fewer: ${kind}` : `${String(facts.length - SHOWN_FACTS)} more: ${kind}`
          }
          onClick={() => setShowsAll(!showsAll)}
          className="ml-3.5 h-7 cursor-pointer rounded-capsule border-0 bg-transparent px-2 text-body text-fg-subtle outline-none hover:bg-fill-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus"
        >
          {showsAll ? "Show fewer" : `${String(facts.length - SHOWN_FACTS)} more`}
        </button>
      )}
    </section>
  );
}
