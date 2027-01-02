import {
  countMetFindings,
  TASK_FINDING_LABELS,
  type TaskDeliveryFinding,
  type TaskFinding,
} from "@sigo/tasks/contract";
import { Check, ChevronRight } from "lucide-react";
import { useId, useState, type ReactNode } from "react";

import { VerdictMark } from "../../ui/decision-card-marks.tsx";
import { AgentMark, cn } from "../../ui/index.ts";
import type { ChecklistAnswer } from "./task-checklist-answer.ts";

// The checklist of a Task once a result answered it (TaskChecklist board, decision 0273): the verdict of the agent
// stands in the place of the checkbox, in the order that the person wrote. A Result draws whole rows. In a description
// the words belong to the editor, and the parts of a row stand around them (`TaskChecklistInEditor`).

export function VerdictLead({ finding }: { readonly finding: TaskFinding }) {
  return (
    <>
      <VerdictMark
        verdict={finding}
        className={cn("size-4", finding === "not_met" && "stroke-surface-card")}
      />
      {finding === "met" && <span className="sr-only">{TASK_FINDING_LABELS.met}: </span>}
    </>
  );
}

/** What is not met says so in words, because nobody should have to know a mark. */
export function VerdictWord({ finding }: { readonly finding: TaskFinding }) {
  if (finding === "met") return null;
  return (
    <span className="flex-none text-label font-medium text-fg">{TASK_FINDING_LABELS[finding]}</span>
  );
}

export function NoteArrow({ isOpen }: { readonly isOpen: boolean }) {
  return (
    <ChevronRight
      aria-hidden="true"
      className={cn("size-2.5 flex-none text-fg-subtle", isOpen && "rotate-90")}
      strokeWidth={2.7}
    />
  );
}

export function VerdictNote({ children }: { readonly children: string }) {
  return (
    <span className="block pb-0.75 text-body leading-5 wrap-anywhere whitespace-pre-wrap text-fg-muted">
      {children}
    </span>
  );
}

/** Who answered the checklist, and how much of it is met. A tick of a person does not count. */
export function CheckedBy({
  answer: { agentName, revision, findings },
}: {
  readonly answer: ChecklistAnswer;
}) {
  return (
    <p className="m-0 flex items-center gap-1.75 text-label leading-4 text-fg-subtle">
      <AgentMark agent={agentName.replaceAll(" ", "-")} fallback="agent" aria-hidden />
      {/* A paragraph of the description has a color of its own. */}
      <span className="text-fg-subtle">{`Checked by ${agentName} in ${revision}. ${countMetFindings(findings)}`}</span>
    </p>
  );
}

/** Rows that are only read. */
export function TaskChecklist({
  findings,
  ticked,
  renderWords,
}: {
  readonly findings: readonly TaskDeliveryFinding[];
  /** Which ones a person ticked. */
  readonly ticked?: readonly boolean[];
  readonly renderWords: (item: string) => ReactNode;
}) {
  return (
    <ul aria-label="Checklist" className="m-0 list-none p-0 text-body-xl leading-6">
      {findings.map((finding, index) => (
        <ChecklistRow
          // The same words can be in a checklist twice, and nothing moves in a list that is only read.
          key={`${String(index)}:${finding.item}`}
          finding={finding}
          isTicked={ticked?.[index] ?? false}
          words={renderWords(finding.item)}
        />
      ))}
    </ul>
  );
}

function ChecklistRow({
  finding: { finding, note },
  isTicked,
  words,
}: {
  readonly finding: TaskDeliveryFinding;
  readonly isTicked: boolean;
  readonly words: ReactNode;
}) {
  const [isOpen, setOpen] = useState(false);
  const noteId = useId();
  const isMet = finding === "met";
  const isShown = note !== "" && (isOpen || !isMet);
  const row = (
    <>
      <span className="mt-1 flex-none">
        <VerdictLead finding={finding} />
      </span>
      <span className="min-w-0 flex-1 wrap-anywhere">{words}</span>
      <span className="flex h-6 flex-none items-center gap-2.5">
        <VerdictWord finding={finding} />
        {isMet && note !== "" && <NoteArrow isOpen={isOpen} />}
        {isTicked && (
          <span
            role="img"
            aria-label="Ticked"
            className="grid size-4 place-items-center rounded-inner bg-fill-primary text-fg-on-primary"
          >
            <Check aria-hidden="true" className="size-2.5" strokeWidth={3.5} />
          </span>
        )}
      </span>
    </>
  );
  const rowClass = "-mx-2.5 flex items-start gap-2.5 rounded-row px-2.5 py-0.75";
  return (
    <li>
      {isMet && note !== "" ? (
        <button
          type="button"
          aria-expanded={isOpen}
          aria-controls={isShown ? noteId : undefined}
          onClick={() => setOpen(!isOpen)}
          className={cn(
            rowClass,
            "w-[calc(100%+1.25rem)] cursor-pointer border-0 bg-transparent text-left text-inherit outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus",
          )}
        >
          {row}
        </button>
      ) : (
        <div className={rowClass}>{row}</div>
      )}
      {isShown && (
        <div id={noteId} className="pl-6.5">
          <VerdictNote>{note}</VerdictNote>
        </div>
      )}
    </li>
  );
}
