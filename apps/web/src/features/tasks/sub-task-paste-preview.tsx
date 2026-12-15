import { MAX_CREATE_TASK_BATCH_SIZE } from "@sigo/tasks/contract";
import { useEffect, useId, useRef } from "react";

import { cn } from "../../ui/index.ts";
import type { parseSubTaskPaste } from "./sub-task-paste.ts";

export function SubTaskPastePreview({
  text,
  rows,
  selected,
  onEdit,
  onSelect,
}: {
  readonly text: string;
  readonly rows: ReturnType<typeof parseSubTaskPaste>;
  readonly selected: ReadonlySet<number>;
  readonly onEdit: (text: string) => void;
  readonly onSelect: (index: number, included: boolean) => void;
}) {
  const errorId = useId();
  const firstCheckboxRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const overLimit = rows.length > MAX_CREATE_TASK_BATCH_SIZE;

  useEffect(() => {
    (overLimit ? textareaRef.current : firstCheckboxRef.current)?.focus();
  }, [overLimit]);

  if (overLimit) {
    const excess = rows.length - MAX_CREATE_TASK_BATCH_SIZE;
    return (
      <div className="flex flex-col gap-1.5">
        <textarea
          ref={textareaRef}
          aria-label="Pasted lines"
          aria-invalid="true"
          aria-describedby={errorId}
          rows={6}
          value={text}
          onChange={(event) => onEdit(event.target.value)}
          className="rounded-control w-full resize-y border border-danger bg-transparent px-2.5 py-1.5 text-body text-fg outline-none focus-visible:ring-2 focus-visible:ring-line-focus"
        />
        <span id={errorId} role="alert" className="text-label text-danger">
          {rows.length} lines pasted. You can create up to {MAX_CREATE_TASK_BATCH_SIZE} sub-tasks at
          once. Remove {excess} {excess === 1 ? "line" : "lines"} to continue.
        </span>
      </div>
    );
  }

  return (
    <>
      <div className="flex flex-wrap items-baseline gap-x-2">
        <h3 className="m-0 text-body font-semibold text-fg">
          Create sub-tasks from {rows.length} lines
        </h3>
        <span className="text-label text-fg-subtle">Indented lines go under the line above.</span>
      </div>
      <ul
        aria-label="Pasted lines"
        className="m-0 flex max-h-64 list-none flex-col overflow-y-auto p-0"
      >
        {rows.map(({ title, depth, checkedOff }, index) => (
          // oxlint-disable-next-line react/no-array-index-key -- Source line order identifies rows, including duplicate titles.
          <li key={index}>
            <label
              className={cn(
                "flex min-h-7 min-w-0 items-center gap-2 rounded-row text-body hover:bg-fill-hover",
                depth === 1 && "pl-4",
                depth === 2 && "pl-8",
                depth >= 3 && "pl-12",
                selected.has(index) ? "text-fg" : "text-fg-muted",
              )}
            >
              <input
                ref={index === 0 ? firstCheckboxRef : undefined}
                type="checkbox"
                aria-label={`Create ${title}`}
                checked={selected.has(index)}
                onChange={(event) => onSelect(index, event.target.checked)}
                className="size-3.5 shrink-0 accent-accent"
              />
              <span className="min-w-0 truncate" title={title}>
                {title}
              </span>
              {checkedOff && (
                <span className="shrink-0 text-label text-fg-subtle">Already checked off</span>
              )}
            </label>
          </li>
        ))}
      </ul>
    </>
  );
}
