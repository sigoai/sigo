// The question body of a Bot Decision card (decision 0141): the agent's own options, or several questions in turn.
import type { QuestionDecisionOption, QuestionDecisionQuestion } from "@sigo/bots/contract";
import { useQuestionSteps } from "@sigo/conversations/headless";

import { cn } from "./lib/utils.ts";

/** The agent's own options; a multiple choice's (`checked` given) are checkboxes that toggle. */
export function QuestionOptions({
  options,
  checked,
  disabled,
  onPick,
  onTyped,
}: {
  readonly options: readonly QuestionDecisionOption[];
  readonly checked?: readonly string[] | undefined;
  readonly disabled: boolean;
  readonly onPick: (option: QuestionDecisionOption) => void;
  readonly onTyped: () => void;
}) {
  return (
    <div role="group" aria-label="Quick options" className="flex flex-col gap-1.5">
      {options.map((opt) => {
        const box = checked !== undefined && !opt.typed;
        const on = box && checked.includes(opt.key);
        return (
          <button
            key={opt.key}
            type="button"
            disabled={disabled}
            data-slot="decision-question-option"
            data-option-key={opt.key}
            {...(box && { role: "checkbox", "aria-checked": on })}
            onClick={() => (opt.typed ? onTyped() : onPick(opt))}
            className="flex min-h-7.5 cursor-pointer items-center gap-2.5 rounded-capsule border-0 bg-surface-popover px-3.5 py-1 text-left text-body text-fg shadow-rest ring-1 ring-line-hair transition-colors outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus disabled:cursor-default disabled:text-fg-disabled"
          >
            <span
              className={cn(
                "font-mono text-caption",
                on ? "rounded-inner bg-accent px-1 text-fg-on-accent" : "text-fg-subtle",
              )}
            >
              {opt.key}
            </span>
            <span className="flex min-w-0 flex-1 flex-col py-0.5">
              <span>{opt.label}</span>
              {opt.description && (
                <span className="text-label text-fg-subtle">{opt.description}</span>
              )}
            </span>
          </button>
        );
      })}
    </div>
  );
}

/** Several questions asked together, one after another, sent at once after the last (decision 0141). */
export function QuestionSteps({
  questions,
  disabled,
  onPicks,
  onTyped,
}: {
  readonly questions: readonly QuestionDecisionQuestion[];
  readonly disabled: boolean;
  readonly onPicks: (picks: readonly (readonly string[])[]) => void;
  readonly onTyped: () => void;
}) {
  const { step, last, chosen, multiple, choose, advance, back } = useQuestionSteps(
    questions,
    onPicks,
  );
  const current = questions[step];
  if (!current) return null;
  const link =
    "h-6.5 cursor-pointer rounded-capsule border-0 bg-transparent px-2 text-label font-medium text-accent hover:bg-fill-hover disabled:cursor-default disabled:text-fg-disabled disabled:hover:bg-transparent";
  return (
    <>
      <span data-slot="decision-question-step" className="text-label text-fg-subtle">
        {[current.header, `${step + 1} of ${questions.length}`].filter(Boolean).join(" · ")}
      </span>
      <p className="m-0 text-body whitespace-pre-wrap">{current.question}</p>
      <QuestionOptions
        key={step}
        options={current.options}
        checked={multiple ? chosen : undefined}
        disabled={disabled}
        onPick={(opt) => choose(opt.key)}
        onTyped={onTyped}
      />
      {(step > 0 || multiple) && (
        <div className="flex items-center">
          {step > 0 && (
            <button type="button" disabled={disabled} onClick={back} className={link}>
              Back
            </button>
          )}
          <span className="flex-1" />
          {multiple && (
            <button
              type="button"
              disabled={disabled || chosen.length === 0}
              onClick={advance}
              className={link}
            >
              {last ? "Send" : "Next"}
            </button>
          )}
        </div>
      )}
    </>
  );
}
