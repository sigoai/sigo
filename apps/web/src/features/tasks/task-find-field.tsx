import { useStore } from "@sigo/state/react";
import { Search, X } from "lucide-react";
import { use, useEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";

import { TabInFrontContext } from "../desktop-host/page-on-screen.ts";
import { useShortcut, useShortcutHint } from "../keyboard/shortcuts.ts";
import { FIND_RESULTS_ID } from "./task-find-line.tsx";
import type { TaskListRowState } from "./task-list-row-state.ts";
import { isTaskComposingKey } from "./task-undo-stack.ts";
import type { TaskFind } from "./use-task-find.ts";

/** The element id of the active result, which the field points to while it keeps the focus. */
export const FIND_RESULT_ID = "task-find-result";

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
  readonly rowState: TaskListRowState;
  /** What a screen reader hears about the results. Empty while there is nothing to look for. */
  readonly status: string;
  /** Set while there is a text: how many Tasks of the View have it. */
  readonly count: { readonly found: number; readonly viewCount: number } | undefined;
}

/** A magnifier, and in its place the field of `Find in view` once it is open (DeskTaskList, `find-*`). */
export function TaskFindField(props: TaskFindFieldProps) {
  const { input } = props;
  const isComposingRef = useRef(false);
  const hint = useShortcutHint("find-in-view");
  // Desktop keeps the lists of other tabs in the page.
  const isInFront = use(TabInFrontContext);
  useShortcut(
    "find-in-view",
    () => {
      // Opening it gives it the focus.
      // Selecting would end the word that an input method composes.
      if (props.open && !isComposingRef.current) input.current?.select();
      props.show();
      input.current?.focus();
    },
    { registered: isInFront },
  );
  if (props.open) return <OpenField {...props} isComposingRef={isComposingRef} />;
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

function OpenField({
  input,
  text,
  setText,
  close,
  results,
  rowState,
  status,
  isComposingRef,
}: TaskFindFieldProps & { readonly isComposingRef: RefObject<boolean> }) {
  const resultDrawn = useStore(rowState.store, (state) => state.resultDrawn);
  // What an input method is composing. The list waits for the word.
  const [composing, setComposing] = useState<string | null>(null);
  // On the way back from a Task too, so the keyboard goes on where it was.
  useEffect(() => {
    input.current?.focus({ preventScroll: true });
    // The button that closes the field can end it in the middle of a word.
    return () => {
      isComposingRef.current = false;
    };
  }, [input, isComposingRef]);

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
        aria-activedescendant={resultDrawn ? FIND_RESULT_ID : undefined}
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
        onCompositionStart={({ currentTarget }) => {
          isComposingRef.current = true;
          setComposing(currentTarget.value);
        }}
        onCompositionEnd={({ currentTarget }) => {
          isComposingRef.current = false;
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
      {/* In the page before its first text, because a region that comes with its text is not read. */}
      <span role="status" aria-label="Find in view" className="sr-only">
        {status}
      </span>
    </div>
  );
}

/** How many of how many, in place of the number of open Tasks. The field says it to a screen reader. */
export function TaskFindCount({
  found,
  viewCount,
}: {
  readonly found: number;
  readonly viewCount: number;
}) {
  return (
    <span
      aria-hidden="true"
      className="flex-none px-1.5 text-label text-fg-subtle tabular-nums"
    >{`${String(found)} / ${String(viewCount)}`}</span>
  );
}
