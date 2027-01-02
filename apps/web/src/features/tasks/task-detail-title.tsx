import { useEffect, useRef, useState, type Ref } from "react";

import { cn } from "../../ui/index.ts";
import { isTaskComposingKey } from "./task-undo-stack.ts";

/** The same in both looks, so that a title has the same lines while it is edited. */
const TEXT_CLASS = "block w-full min-w-0 wrap-anywhere whitespace-pre-wrap";
const BARE_CLASS =
  "m-0 border-0 bg-transparent p-0 text-left font-inherit text-inherit tracking-inherit outline-none";

export function TaskDetailTitle({
  title,
  canMutate,
  onRename,
  ref,
}: {
  readonly title: string;
  readonly canMutate: boolean;
  readonly onRename: (title: string) => void;
  readonly ref?: Ref<HTMLHeadingElement>;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const isEditing = draft !== null;
  const field = useRef<HTMLTextAreaElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const leftByKey = useRef(false);

  useEffect(() => {
    if (isEditing) {
      const element = field.current;
      element?.focus({ preventScroll: true });
      element?.setSelectionRange(element.value.length, element.value.length);
    } else if (leftByKey.current) {
      leftByKey.current = false;
      button.current?.focus({ preventScroll: true });
    }
  }, [isEditing]);

  function commitTitle() {
    const trimmed = draft?.trim();
    setDraft(null);
    if (trimmed && trimmed !== title) onRename(trimmed);
  }

  return (
    <h1 ref={ref} className="m-0 text-headline font-semibold tracking-[-0.005em] text-fg">
      {!canMutate ? (
        <span className={TEXT_CLASS}>{title}</span>
      ) : isEditing ? (
        // The hidden copy of the text gives the field its height.
        <span className="grid rounded-inner outline-2 outline-offset-6 outline-line-focus">
          <span aria-hidden="true" className={cn(TEXT_CLASS, "invisible col-start-1 row-start-1")}>
            {draft || " "}
          </span>
          <textarea
            ref={field}
            rows={1}
            aria-label="Task title"
            value={draft}
            // A title is one line of text, however many lines it takes on the page.
            onChange={(event) => setDraft(event.target.value.replaceAll(/\r?\n/g, " "))}
            onBlur={commitTitle}
            onKeyDown={(event) => {
              if (isTaskComposingKey(event)) return;
              if (event.key === "Enter") {
                event.preventDefault();
                leftByKey.current = true;
                commitTitle();
              } else if (event.key === "Escape") {
                event.preventDefault();
                leftByKey.current = true;
                setDraft(null);
              }
            }}
            className={cn(
              TEXT_CLASS,
              BARE_CLASS,
              "col-start-1 row-start-1 h-full resize-none overflow-hidden",
            )}
          />
        </span>
      ) : (
        <button
          ref={button}
          type="button"
          data-slot="task-title-button"
          onClick={() => setDraft(title)}
          className={cn(
            TEXT_CLASS,
            BARE_CLASS,
            "cursor-text rounded-inner outline-offset-6 focus-visible:outline-2 focus-visible:outline-line-focus",
          )}
        >
          {title}
        </button>
      )}
    </h1>
  );
}
