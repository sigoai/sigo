import { ChevronDown, ChevronUp } from "lucide-react";
import { useEffect, useRef } from "react";

import { cn } from "../../ui/index.ts";
import type { TaskPlace, TaskStep } from "./task-source-list.ts";

export const TASK_HEADER_ICON_BUTTON_CLASS =
  "grid size-7 flex-none cursor-pointer place-items-center rounded-capsule border-0 bg-transparent p-0 text-fg-muted outline-none hover:bg-fill-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus";

const STEPS = [
  { step: "previous", label: "Previous Task", key: "K", Icon: ChevronUp },
  { step: "next", label: "Next Task", key: "J", Icon: ChevronDown },
] as const;

/** Where the Task is in the list it was opened from, and the way to the ones beside it. */
export function TaskPlaceControls({
  place,
  focused,
  onStep,
}: {
  readonly place: TaskPlace;
  /** The button that led here: it keeps the focus, so that it can be pressed again. */
  readonly focused: TaskStep | undefined;
  readonly onStep: (step: TaskStep, fromButton: boolean) => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (focused) root.current?.querySelector<HTMLElement>(`[data-step="${focused}"]`)?.focus();
  }, [focused]);
  return (
    <div ref={root} className="flex flex-none items-center gap-1">
      <span data-slot="task-place" className="px-1 text-label text-fg-subtle tabular-nums">
        <span className="sr-only">Task </span>
        {place.position}
        <span aria-hidden="true"> / </span>
        <span className="sr-only"> of </span>
        {place.total}
      </span>
      {STEPS.map(({ step, label, key, Icon }) => {
        const atEnd = place[step] === undefined;
        return (
          <button
            key={step}
            type="button"
            data-step={step}
            aria-label={label}
            aria-keyshortcuts={key}
            // Not `disabled`: that would take the focus away from whoever steps to the end.
            aria-disabled={atEnd}
            title={`${label} (${key})`}
            onClick={() => onStep(step, true)}
            className={cn(
              TASK_HEADER_ICON_BUTTON_CLASS,
              atEnd &&
                "cursor-default text-fg-disabled hover:bg-transparent hover:text-fg-disabled",
            )}
          >
            <Icon aria-hidden="true" className="size-3.5" />
          </button>
        );
      })}
    </div>
  );
}
