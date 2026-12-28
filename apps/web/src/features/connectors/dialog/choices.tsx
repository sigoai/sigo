import type { KeyboardEvent } from "react";

import { cn } from "../../../ui/index.ts";

const STEPS: Readonly<Record<string, number>> = {
  ArrowLeft: -1,
  ArrowUp: -1,
  ArrowRight: 1,
  ArrowDown: 1,
};

/** One choice out of a few words in a row. The arrow keys move it, Tab passes it once. */
export function Choices<Value extends string>({
  label,
  labelledBy,
  options,
  value,
  onChange,
  even = false,
  className,
}: {
  readonly label?: string | undefined;
  readonly labelledBy?: string | undefined;
  readonly options: readonly { readonly value: Value; readonly label: string }[];
  readonly value: Value;
  readonly onChange: (value: Value) => void;
  /** In a well, all of one width. */
  readonly even?: boolean | undefined;
  readonly className?: string | undefined;
}) {
  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const step = STEPS[event.key];
    if (step === undefined) return;
    event.preventDefault();
    const at = options.findIndex((option) => option.value === value);
    const index = (at + step + options.length) % options.length;
    const next = options[index];
    if (!next) return;
    onChange(next.value);
    event.currentTarget.querySelectorAll<HTMLElement>("[role=radio]")[index]?.focus();
  }

  return (
    <div
      role="radiogroup"
      tabIndex={-1}
      aria-label={label}
      aria-labelledby={labelledBy}
      onKeyDown={onKeyDown}
      className={cn(
        "gap-0.5 outline-none",
        even ? "grid auto-cols-fr grid-flow-col rounded-row bg-fill-faint p-0.5" : "flex flex-none",
        className,
      )}
    >
      {options.map((option) => {
        const chosen = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={chosen}
            tabIndex={chosen ? 0 : -1}
            onClick={() => onChange(option.value)}
            className={cn(
              "cursor-pointer rounded-row border-0 px-2.5 text-body font-medium whitespace-nowrap transition-colors outline-none focus-visible:ring-2 focus-visible:ring-line-focus",
              even ? "h-8" : "h-7",
              chosen ? "bg-fill-selected text-fg" : "bg-transparent text-fg-muted hover:text-fg",
            )}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
