import type { QuestionDecisionOption } from "@sigo/bots/contract";

/** The quick answers of a Bot Decision card's question. */
export function QuestionOptions({
  options,
  disabled,
  onPick,
}: {
  readonly options: readonly QuestionDecisionOption[];
  readonly disabled: boolean;
  readonly onPick: (option: QuestionDecisionOption) => void;
}) {
  return (
    <div role="group" aria-label="Quick options" className="flex flex-col gap-1.5">
      {options.map((opt) => (
        <button
          key={opt.key}
          type="button"
          disabled={disabled}
          data-slot="decision-question-option"
          data-option-key={opt.key}
          onClick={() => onPick(opt)}
          className="flex min-h-8 cursor-pointer items-center gap-2.5 rounded-row border-0 bg-fill-faint px-3 py-1 text-left text-body text-fg transition-colors outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus disabled:cursor-default disabled:text-fg-disabled"
        >
          <span className="font-mono text-caption text-fg-subtle">{opt.key}</span>
          <span className="flex min-w-0 flex-1 flex-col py-0.5">
            <span>{opt.label}</span>
            {opt.description && (
              <span className="text-label text-fg-subtle">{opt.description}</span>
            )}
          </span>
        </button>
      ))}
    </div>
  );
}
