import { useRef, useState } from "react";

import { isTaskComposingKey } from "./task-undo-stack.ts";

export function TaskDetailTitle({
  title,
  canMutate,
  onRename,
}: {
  readonly title: string;
  readonly canMutate: boolean;
  readonly onRename: (title: string) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState<string | null>(null);

  function commitTitle() {
    const trimmed = draft?.trim();
    setDraft(null);
    if (trimmed && trimmed !== title) onRename(trimmed);
  }

  return (
    <h1 className="m-0 text-display-sm font-semibold tracking-tight text-fg">
      {!canMutate ? (
        title
      ) : draft !== null ? (
        <input
          ref={inputRef}
          type="text"
          aria-label="Task title"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={commitTitle}
          onKeyDown={(event) => {
            if (isTaskComposingKey(event)) return;
            if (event.key === "Enter") {
              event.preventDefault();
              commitTitle();
            } else if (event.key === "Escape") {
              event.preventDefault();
              setDraft(null);
            }
          }}
          className="font-inherit tracking-inherit m-0 -mx-1 block w-full rounded-inner border-0 bg-fill-faint px-1 py-0 text-fg text-inherit ring-2 ring-line-focus outline-none"
        />
      ) : (
        <button
          type="button"
          data-slot="task-title-button"
          onClick={() => {
            setDraft(title);
            requestAnimationFrame(() => inputRef.current?.focus());
          }}
          className="font-inherit tracking-inherit m-0 -mx-1 block w-full cursor-text rounded-inner border-0 bg-transparent px-1 py-0 text-left text-fg text-inherit outline-none hover:bg-fill-faint focus-visible:ring-2 focus-visible:ring-line-focus"
        >
          {title}
        </button>
      )}
    </h1>
  );
}
