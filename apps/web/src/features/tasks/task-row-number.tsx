import type { TaskRow, TextRange } from "@sigo/tasks/contract";

import { cn } from "../../ui/index.ts";
import { FoundText } from "./task-find-mark.tsx";

/** Text as wide as the longest number of these Tasks. Digits have one width, so only how many there are counts. */
export function widestTaskNumber(workspaceKey: string, tasks: Iterable<TaskRow>): string {
  let key = workspaceKey;
  // Two digits at least, which is also room for the ellipsis of a Task that has no number yet.
  let largest = 10;
  for (const { number, identifier } of tasks) {
    if (number === null) continue;
    key ||= identifier?.slice(0, identifier.lastIndexOf("-")) ?? "";
    largest = Math.max(largest, number);
  }
  return `${key}-${"0".repeat(String(largest).length)}`;
}

/**
 * The number of a Task in a list. An invisible `widest` holds the column open, so every row has the same width at any
 * text size and nothing is measured. Without children it only keeps the place.
 */
export function TaskRowNumber({
  widest,
  label,
  pending = false,
  ranges,
  children,
}: {
  readonly widest: string;
  readonly label?: string | undefined;
  readonly pending?: boolean;
  /** What `Find in view` matched in it. */
  readonly ranges?: readonly TextRange[] | undefined;
  readonly children?: string | undefined;
}) {
  return (
    <span
      data-slot="task-row-number"
      data-widest={widest}
      data-pending-number={pending ? "true" : undefined}
      aria-label={label}
      aria-hidden={children === undefined ? true : undefined}
      className={cn(
        "flex-none text-label whitespace-nowrap tabular-nums before:invisible before:block before:h-0 before:content-[attr(data-widest)]",
        pending ? "text-fg-disabled" : "text-fg-muted",
      )}
    >
      {children !== undefined && <FoundText text={children} ranges={ranges} />}
    </span>
  );
}
