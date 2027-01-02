import { Search, X } from "lucide-react";
import { useEffect, useState, type KeyboardEvent, type RefObject } from "react";

import { useShortcut, useShortcutHint } from "../keyboard/shortcuts.ts";
import { isTaskComposingKey } from "./task-undo-stack.ts";
import type { TaskFind } from "./use-task-find.ts";

/** The element id of the active result, which the field points to while it keeps the focus. */
export const FIND_RESULT_ID = "task-find-result";
/** The element id of the List or the Kanban that holds the results. */
export const FIND_RESULTS_ID = "task-find-results";

/** Moves through the results and opens the active one. The List and the Kanban each have their own. */
export interface TaskFindResults {
  readonly step: (delta: 1 | -1) => void;
  readonly open: () => void;
  /** Takes the focus when the field closes. */
  readonly focus: () => void;
}

export interface TaskFindFieldProps extends Pick<
  TaskFind,
  "text" | "open" | "show" | "setText" | "close"
> {
  readonly input: RefObject<HTMLInputElement | null>;
  readonly results: TaskFindResults;
  /** A folded Kanban column can hold the only results, and then none is active. */
  readonly hasActive: boolean;
  /** Set while there is a text: how many Tasks of the View have it. */
  readonly count: { readonly found: number; readonly viewCount: number } | undefined;
}

/** A magnifier, and in its place the field of `Find in view` once it is open (DeskTaskList, `find-*`). */
export function TaskFindField(props: TaskFindFieldProps) {
  const { input } = props;
  const hint = useShortcutHint("find-in-view");
  useShortcut("find-in-view", () => {
    // Opening it gives it the focus.
    if (props.open) input.current?.select();
    props.show();
    input.current?.focus();
  });
  if (props.open) return <OpenField {...props} />;
  return (
    <button
      type="button"
      aria-label="Find in view"
      title={`Find in view ${hint}`.trim()}
      onClick={props.show}
      className="grid size-7 flex-none cursor-pointer place-items-center rounded-capsule border-0 bg-transparent p-0 text-fg-muted outline-none hover:bg-fill-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus"
    >
      <Search aria-hidden="true" className="size-3.5" />
    </button>
  );
}

function OpenField({ input, text, setText, close, results, hasActive }: TaskFindFieldProps) {
  // What an input method is composing. The list waits for the word.
  const [composing, setComposing] = useState<string | null>(null);
  // On the way back from a Task too, so the keyboard goes on where it was.
  useEffect(() => input.current?.focus({ preventScroll: true }), [input]);

  function onKeyDown(event: KeyboardEvent) {
    if (composing !== null || isTaskComposingKey(event.nativeEvent)) return;
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    if (event.key === "Escape") close();
    else if (event.key === "ArrowDown") results.step(1);
    else if (event.key === "ArrowUp") results.step(-1);
    else if (event.key === "Enter") results.open();
    else return;
    event.preventDefault();
    event.stopPropagation();
  }

  return (
    <div
      role="search"
      className="mr-1 ml-2 flex h-7 max-w-54 min-w-32 flex-[0_1_13.5rem] items-center gap-1.75 rounded-capsule bg-fill-faint pr-0.75 pl-2.5 text-fg-subtle focus-within:ring-2 focus-within:ring-line-focus @max-[40rem]:order-last @max-[40rem]:mx-0 @max-[40rem]:max-w-none @max-[40rem]:basis-full"
    >
      <Search aria-hidden="true" className="size-3.5 flex-none" />
      <input
        ref={input}
        type="search"
        aria-label="Find in view"
        aria-controls={FIND_RESULTS_ID}
        aria-activedescendant={hasActive ? FIND_RESULT_ID : undefined}
        placeholder="Find in view"
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="off"
        spellCheck={false}
        maxLength={256}
        value={composing ?? text}
        onChange={({ target, nativeEvent }) => {
          if (nativeEvent instanceof InputEvent && nativeEvent.isComposing)
            setComposing(target.value);
          else {
            setComposing(null);
            setText(target.value);
          }
        }}
        onCompositionStart={({ currentTarget }) => setComposing(currentTarget.value)}
        onCompositionEnd={({ currentTarget }) => {
          setComposing(null);
          setText(currentTarget.value);
        }}
        onKeyDown={onKeyDown}
        className="min-w-0 flex-1 appearance-none border-0 bg-transparent p-0 text-label leading-4.5 text-fg outline-none placeholder:text-fg-subtle [&::-webkit-search-cancel-button]:hidden"
      />
      <button
        type="button"
        aria-label="Close Find in view"
        title="Close Esc"
        aria-keyshortcuts="Escape"
        onClick={close}
        className="grid size-5.5 flex-none cursor-pointer place-items-center rounded-capsule border-0 bg-transparent p-0 text-fg-subtle outline-none hover:bg-fill-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus"
      >
        <X aria-hidden="true" className="size-3" />
      </button>
    </div>
  );
}

/** How many of how many, in place of the number of open Tasks. */
export function TaskFindCount({
  found,
  viewCount,
}: {
  readonly found: number;
  readonly viewCount: number;
}) {
  return (
    <span role="status" className="flex-none px-1.5 text-label text-fg-subtle tabular-nums">
      <span aria-hidden="true">{`${String(found)} / ${String(viewCount)}`}</span>
      <span className="sr-only">{`${String(found)} of ${String(viewCount)} Tasks`}</span>
    </span>
  );
}
