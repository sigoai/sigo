import type { LendTaskView } from "@sigo/bots/contract";
import { X } from "lucide-react";
import { useId, useRef, useState } from "react";

import { Action, FOCUS, Footer, Offline, SMALL } from "./bot-lend-card-parts.tsx";
import { cn } from "./lib/utils.ts";

const FIELD = cn(
  "box-border block w-full min-w-0 resize-none rounded-row border-0 bg-fill-faint px-3 text-body-lg leading-5.25 font-normal text-fg ring-1 ring-line-well ring-inset",
  FOCUS,
);

export interface TaskWords {
  /** The version of the Task that the words were written from. */
  readonly version: number;
  readonly title: string;
  readonly about: string;
  readonly checks: readonly string[];
}

/** `conflict` when the Task was changed after the version of the words. */
export type SaveWords = (words: TaskWords) => Promise<"saved" | "conflict" | "failed">;

interface CheckLine {
  readonly id: number;
  readonly text: string;
}

/** The Task as fields, in the card and next to the conversation it came from. */
export function TaskFields({
  view,
  onSave,
  onDone,
}: {
  readonly view: LendTaskView;
  readonly onSave: SaveWords;
  readonly onDone: () => void;
}) {
  const doneWhen = useId();
  const nextId = useRef(view.checks.length);
  const [title, setTitle] = useState(view.title);
  const [about, setAbout] = useState(view.about);
  const [checks, setChecks] = useState<readonly CheckLine[]>(() =>
    view.checks.map((text, id) => ({ id, text })),
  );
  const [openedAt] = useState(view.version);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<"conflict" | "failed">();
  const off = view.offline !== undefined || saving || title.trim() === "";

  async function save() {
    if (off) return;
    // `Save mine` was pressed with the other words known, so it may replace them.
    const version = problem === "conflict" ? view.version : openedAt;
    setSaving(true);
    const result = await onSave({ version, title, about, checks: checks.map(({ text }) => text) });
    setSaving(false);
    if (result === "saved") onDone();
    else setProblem(result);
  }

  return (
    <form
      // The pages give every form a width and a margin of their own.
      className="m-0 flex max-w-none flex-col gap-0"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
          event.preventDefault();
          if (!event.repeat) void save();
        }
      }}
    >
      <label className={cn("mt-3.5 flex flex-col gap-1.5 font-medium text-fg-muted", SMALL)}>
        Task
        <textarea
          autoFocus
          rows={1}
          value={title}
          onChange={(event) => setTitle(event.target.value.replaceAll("\n", " "))}
          className={cn(FIELD, "field-sizing-content min-h-9 py-1.75")}
        />
      </label>
      <label className={cn("mt-3.5 flex flex-col gap-1.5 font-medium text-fg-muted", SMALL)}>
        What to do
        <textarea
          rows={2}
          value={about}
          onChange={(event) => setAbout(event.target.value)}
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
              onChange={(event) => {
                const words = event.target.value.replaceAll("\n", " ");
                setChecks((lines) =>
                  lines.map((line) => (line.id === id ? { id, text: words } : line)),
                );
              }}
              className={cn(FIELD, "field-sizing-content min-h-9 flex-1 py-1.75")}
            />
            <button
              type="button"
              aria-label={`Remove ${text || "empty line"}`}
              onClick={() => setChecks((lines) => lines.filter((line) => line.id !== id))}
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
          onClick={() => {
            const id = nextId.current++;
            setChecks((lines) => [...lines, { id, text: "" }]);
          }}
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
          {problem === "conflict"
            ? "This Task was changed somewhere else meanwhile. Your text is still here."
            : "Not saved. Your text is still here, so you can try again."}
        </p>
      )}
      <Footer>
        <Action type="submit" variant="primary" disabled={off}>
          {problem === "conflict" ? "Save mine" : "Save"}
        </Action>
        <Action onClick={onDone}>{problem === "conflict" ? "Show the other" : "Cancel"}</Action>
      </Footer>
    </form>
  );
}
