import { useStore } from "@sigo/state/react";
import type { TaskDeliveryFinding } from "@sigo/tasks/contract";
import type { Editor } from "@tiptap/core";
import { useEffect, useEffectEvent, useState } from "react";
import { createPortal } from "react-dom";

import type { ChecklistAnswer, ChecklistStand } from "./task-checklist-answer.ts";
import { type ChecklistVerdicts, type VerdictPlace } from "./task-checklist-verdicts.ts";
import { CheckedBy, NoteArrow, VerdictLead, VerdictNote, VerdictWord } from "./task-checklist.tsx";

const NO_FINDINGS: readonly TaskDeliveryFinding[] = [];

/** What the newest result says, in the editor. */
export function TaskChecklistInEditor({
  editor,
  verdicts,
  answer,
  onStand,
}: {
  readonly editor: Editor | null;
  readonly verdicts: ChecklistVerdicts;
  readonly answer: ChecklistAnswer | undefined;
  readonly onStand: ((stand: ChecklistStand | undefined) => void) | undefined;
}) {
  const findings = answer?.findings ?? NO_FINDINGS;
  useEffect(() => verdicts.answer(editor, findings), [editor, findings, verdicts]);
  const isMatch = useStore(verdicts.match, (state) => state.isMatch);
  const tell = useEffectEvent((stand: ChecklistStand | undefined) => onStand?.(stand));
  useEffect(() => {
    tell(isMatch === undefined ? undefined : isMatch ? "answered" : "changed");
  }, [isMatch]);
  // Another editor, or none, may come after this one.
  useEffect(() => () => tell(undefined), []);
  return answer && <Verdicts key={answer.id} places={verdicts.places} answer={answer} />;
}

/** Draws the parts of each row around the words that the editor holds. */
function Verdicts({
  places,
  answer,
}: {
  readonly places: ChecklistVerdicts["places"];
  readonly answer: ChecklistAnswer;
}) {
  const shown = useStore(places, (state) => state);
  const [opened, setOpened] = useState<readonly number[]>([]);

  function toggle(index: number) {
    setOpened(opened.includes(index) ? opened.filter((it) => it !== index) : [...opened, index]);
  }

  function draw({ part, index }: VerdictPlace) {
    const item = answer.findings[index];
    if (!item) return null;
    const { finding, note } = item;
    const isOpen = finding !== "met" || opened.includes(index);
    switch (part) {
      case "lead":
        return <VerdictLead finding={finding} />;
      case "trail":
        return (
          <>
            <VerdictWord finding={finding} />
            {finding === "met" && note !== "" && (
              <button
                type="button"
                aria-expanded={isOpen}
                aria-label={`What shows it: ${item.item}`}
                title={isOpen ? "Hide what shows it" : "What shows it"}
                // The caret stays where the person writes.
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => toggle(index)}
                className="-m-1.75 grid size-6 cursor-pointer place-items-center rounded-capsule border-0 bg-transparent p-0 outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus"
              >
                <NoteArrow isOpen={isOpen} />
              </button>
            )}
          </>
        );
      case "note":
        return isOpen && note !== "" ? <VerdictNote>{note}</VerdictNote> : null;
      case "by":
        return <CheckedBy answer={answer} />;
    }
  }

  return shown.map((place) => createPortal(draw(place), place.element, place.key));
}
