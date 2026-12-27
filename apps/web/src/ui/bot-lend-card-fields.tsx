import type { TaskWordsView } from "@sigo/bots/contract";
import { useTaskDraft, type SaveTaskWords } from "@sigo/bots/headless";
import { X } from "lucide-react";
import { useId } from "react";

import { Action, FOCUS, Footer, Offline, SMALL } from "./bot-lend-card-parts.tsx";
import { cn } from "./lib/utils.ts";

const FIELD = cn(
  "box-border block w-full min-w-0 resize-none rounded-row border-0 bg-fill-faint px-3 text-body-lg leading-5.25 font-normal text-fg ring-1 ring-line-well ring-inset",
  FOCUS,
);

/** The Task as fields, in the card and next to the conversation it came from. */
export function TaskFields({
  view,
  onSave,
  onDone,
}: {
  readonly view: TaskWordsView;
  readonly onSave: SaveTaskWords;
  readonly onDone: () => void;
}) {
  const doneWhen = useId();
  const draft = useTaskDraft(view, onSave, onDone);
  const { about, checks, conflict, problem, title } = draft;

  return (
    <form
      // The pages give every form a width and a margin of their own.
      className="m-0 flex max-w-none flex-col gap-0"
      onSubmit={(event) => {
        event.preventDefault();
        void draft.save();
      }}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Escape") {
          // Leaves the fields, not the page that the card stands over.
          event.preventDefault();
          event.stopPropagation();
          onDone();
        }
        if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
          event.preventDefault();
          if (!event.repeat) void draft.save();
        }
      }}
    >
      <label className={cn("mt-3.5 flex flex-col gap-1.5 font-medium text-fg-muted", SMALL)}>
        Task
        <textarea
          autoFocus
          rows={1}
          value={title}
          onChange={(event) => draft.setTitle(event.target.value)}
          className={cn(FIELD, "field-sizing-content min-h-9 py-1.75")}
        />
      </label>
      <label className={cn("mt-3.5 flex flex-col gap-1.5 font-medium text-fg-muted", SMALL)}>
        What to do
        <textarea
          rows={2}
          value={about}
          onChange={(event) => draft.setAbout(event.target.value)}
          className={cn(FIELD, "field-sizing-content max-h-60 min-h-15.5 py-2.25")}
        />
      </label>
      <div role="group" aria-labelledby={doneWhen} className="mt-3.5 flex flex-col gap-1.5">
        <span id={doneWhen} className={cn("font-medium text-fg-muted", SMALL)}>
          Done when
        </span>
        {checks.map(({ id, text }) => (
          <span key={id} className="flex items-center gap-1">
            <textarea
              rows={1}
              aria-label="Thing to check"
              value={text}
              onChange={(event) => draft.setCheck(id, event.target.value)}
              className={cn(FIELD, "field-sizing-content min-h-9 flex-1 py-1.75")}
            />
            <button
              type="button"
              aria-label={`Remove ${text || "empty line"}`}
              onClick={() => draft.removeCheck(id)}
              className={cn(
                "grid size-7 flex-none cursor-pointer place-items-center rounded-row border-0 bg-transparent p-0 text-fg-muted hover:bg-fill-regular hover:text-fg",
                FOCUS,
              )}
            >
              <X aria-hidden="true" className="size-3.5" />
            </button>
          </span>
        ))}
        <button
          type="button"
          onClick={draft.addCheck}
          className={cn(
            "-ml-2.5 h-7 cursor-pointer self-start rounded-row border-0 bg-transparent px-2.5 text-body font-medium text-fg-muted hover:bg-fill-regular hover:text-fg",
            FOCUS,
          )}
        >
          Add a line
        </button>
      </div>
      {view.offline && <Offline text={view.offline} />}
      {problem && (
        <p role="status" className="m-0 mt-3 text-pretty text-danger">
          {problem}
        </p>
      )}
      <Footer>
        <Action type="submit" variant="primary" disabled={!draft.canSave}>
          {conflict ? "Save mine" : "Save"}
        </Action>
        <Action onClick={onDone}>{conflict ? "Show the other" : "Cancel"}</Action>
      </Footer>
    </form>
  );
}
