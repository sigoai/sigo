import type { TaskStatusRow } from "@sigo/tasks/contract";
import { useEffect, useRef } from "react";

import { cn, OVERLAY_ITEM_CLASS, overlayContentVariants } from "../../ui/index.ts";
import type { EditorMenuProps } from "../documents/use-editor-menu.ts";
import { TaskStatusGlyph } from "../tasks/task-glyphs.tsx";
import type { CommentSuggestion } from "./comment-suggestions.ts";

/** From the edge of the list to the mark of a row, which stands under the sign. */
export const COMMENT_SUGGESTIONS_INSET = 12;
/** The greatest height of the list: ten rows, and it scrolls. */
export const COMMENT_SUGGESTIONS_HEIGHT = 290;

function Suggestion({
  suggestion,
  statuses,
}: {
  readonly suggestion: CommentSuggestion;
  readonly statuses: readonly TaskStatusRow[];
}) {
  if (suggestion.kind === "member") {
    const { name, email, isGuest } = suggestion.person;
    return (
      <>
        <span
          aria-hidden="true"
          className="grid size-4 flex-none place-items-center rounded-capsule bg-fill-strong text-caption leading-none font-semibold text-fg-muted"
        >
          {name.slice(0, 1).toLocaleUpperCase()}
        </span>
        <span className="min-w-0 flex-1 truncate">
          {name}
          {suggestion.sharesName && email && <span className="text-fg-subtle"> {email}</span>}
        </span>
        {isGuest && <span className="flex-none text-label text-fg-muted">Guest</span>}
      </>
    );
  }
  const { task, status } = suggestion;
  return (
    <>
      <TaskStatusGlyph status={status} statuses={statuses} />
      {task.identifier && (
        <span className="flex-none text-fg-muted tabular-nums">{task.identifier}</span>
      )}
      <span className="min-w-0 flex-1 truncate">{task.title}</span>
    </>
  );
}

/** The list under `@` and `#` (TaskActivity board, `mentioning`). The field keeps the focus. */
export function CommentSuggestionList({
  id,
  items,
  statuses,
  selectedIndex,
  position,
  onSelectIndex,
  onSelectItem,
}: EditorMenuProps<CommentSuggestion> & {
  readonly id: string;
  readonly statuses: readonly TaskStatusRow[];
}) {
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    list.current?.children[selectedIndex]?.scrollIntoView({ block: "nearest" });
  }, [selectedIndex]);
  const isPeople = items[0]?.kind === "member";
  return (
    <div
      ref={list}
      id={id}
      role="listbox"
      aria-label={isPeople ? "People" : "Tasks"}
      style={{ maxHeight: COMMENT_SUGGESTIONS_HEIGHT, ...position }}
      className={cn(
        overlayContentVariants(),
        "thin-scroll absolute z-20 box-border overflow-y-auto",
        isPeople ? "w-60" : "w-75",
      )}
    >
      {items.map((suggestion, index) => (
        <button
          key={suggestion.id}
          id={`${id}-${index}`}
          type="button"
          role="option"
          aria-selected={index === selectedIndex}
          tabIndex={-1}
          onMouseMove={() => {
            if (index !== selectedIndex) onSelectIndex(index);
          }}
          onMouseDown={(event) => {
            event.preventDefault();
            onSelectItem(suggestion);
          }}
          // The keys and the pointer move one selection, so only that row is filled.
          className={cn(
            OVERLAY_ITEM_CLASS,
            "w-full border-0 text-left",
            index === selectedIndex ? "bg-fill-strong" : "bg-transparent",
          )}
        >
          <Suggestion suggestion={suggestion} statuses={statuses} />
        </button>
      ))}
    </div>
  );
}
