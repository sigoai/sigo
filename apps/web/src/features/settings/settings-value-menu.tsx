import { ChevronsUpDown } from "lucide-react";
import type { ReactNode } from "react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "../../ui/index.ts";

export interface SettingsValueChoice<T extends string> {
  readonly value: T;
  readonly label: string;
  readonly disabled?: boolean;
}

/**
 * Quiet value menu at the end of a Settings row (decisions 0137, 0140): the current value and an up-down
 * chevron, no fill until hover. Disabled choices stay listed; `note` under them says how to enable them.
 */
export function SettingsValueMenu<T extends string>({
  label,
  value,
  choices,
  onValueChange,
  disabled,
  note,
  ...trigger
}: {
  /** Name of the setting ("Font", "Option key"); the trigger reads "{label}: {value}". */
  readonly label: string;
  readonly value: T;
  readonly choices: readonly SettingsValueChoice<T>[];
  /** Called for every pick, including the current value. */
  readonly onValueChange: (value: T) => void;
  readonly disabled?: boolean;
  readonly note?: ReactNode;
  readonly id?: string;
  readonly "aria-describedby"?: string;
}) {
  const current = choices.find((choice) => choice.value === value)?.label ?? value;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={`${label}: ${current}`}
          disabled={disabled}
          className="-mr-1.5 inline-flex h-7 max-w-60 min-w-0 flex-none cursor-pointer items-center gap-1.5 rounded-inner border-0 bg-transparent pr-1.5 pl-2 text-body whitespace-nowrap text-fg transition-colors outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus disabled:cursor-default disabled:text-fg-disabled disabled:hover:bg-transparent data-[state=open]:bg-fill-hover"
          {...trigger}
        >
          <span className="truncate">{current}</span>
          <ChevronsUpDown aria-hidden="true" className="size-3 flex-none text-fg-subtle" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-62">
        <DropdownMenuRadioGroup
          value={value}
          onValueChange={(next) => {
            const choice = choices.find((item) => item.value === next);
            if (choice) onValueChange(choice.value);
          }}
        >
          {choices.map((choice) => (
            <DropdownMenuRadioItem
              key={choice.value}
              value={choice.value}
              disabled={choice.disabled ?? false}
            >
              {choice.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        {note !== undefined && (
          <p className="m-0 mx-0.5 mt-1 mb-0.5 border-t border-line-hair px-1.5 pt-1.5 text-label text-fg-subtle">
            {note}
          </p>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
