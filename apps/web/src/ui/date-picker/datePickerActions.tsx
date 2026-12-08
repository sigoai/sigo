import { Clock3Icon } from "lucide-react";
import * as React from "react";
import type { DateRange } from "react-day-picker";

import { Button } from "../button.tsx";
import { cn } from "../lib/utils.ts";
import type { ShortcutItem } from "./datePickerShared.ts";

interface DatePickerShortcutsProps {
  shortcuts: ShortcutItem[];
  onSelect: (value: DateRange) => void;
  isMobile?: boolean;
}

export function DatePickerShortcuts({ shortcuts, onSelect, isMobile }: DatePickerShortcutsProps) {
  if (isMobile) {
    return (
      <div className="flex gap-1 border-b border-line px-4 py-3">
        {shortcuts.map((item) => (
          <Button
            key={item.label}
            type="button"
            variant="ghost"
            size="large"
            className="flex-1 px-4 py-2 text-fg-muted hover:text-fg"
            onClick={() => onSelect(item.value)}
          >
            {item.label}
          </Button>
        ))}
      </div>
    );
  }

  return (
    <div className="flex w-[139px] shrink-0 flex-col gap-1 border-r border-line px-4 py-3">
      {shortcuts.map((item) => (
        <Button
          key={item.label}
          type="button"
          variant="ghost"
          size="large"
          className="justify-start px-4 py-2 text-left text-fg-muted hover:text-fg"
          onClick={() => onSelect(item.value)}
        >
          {item.label}
        </Button>
      ))}
    </div>
  );
}

interface DatePickerFooterProps {
  onCancel: () => void;
  onConfirm: () => void;
  confirmDisabled?: boolean;
  cancelLabel?: string;
  confirmLabel?: string;
  isMobile?: boolean;
}

export function DatePickerFooter({
  onCancel,
  onConfirm,
  confirmDisabled = false,
  cancelLabel = "Cancel",
  confirmLabel = "Confirm",
  isMobile,
}: DatePickerFooterProps) {
  return (
    <div
      className={cn(
        "flex items-center gap-2.5 border-t border-line px-2.5 py-3",
        isMobile ? "justify-center" : "justify-end",
      )}
    >
      <Button
        variant="secondary"
        size="regular"
        className={cn(isMobile && "flex-1")}
        onClick={onCancel}
      >
        {cancelLabel}
      </Button>
      <Button
        variant="secondary"
        size="regular"
        className={cn(isMobile && "flex-1")}
        disabled={confirmDisabled}
        onClick={onConfirm}
      >
        {confirmLabel}
      </Button>
    </div>
  );
}

interface DatePickerTimeFieldProps {
  value: string;
  onChange: (value: string) => void;
  label?: string;
}

export function DatePickerTimeField({ value, onChange, label = "Time" }: DatePickerTimeFieldProps) {
  const inputId = React.useId();
  return (
    <div className="flex w-[280px] items-center gap-4 border-t border-line pt-3">
      <label htmlFor={inputId} className="shrink-0 text-body font-normal text-fg-muted">
        {label}
      </label>
      <div className="relative flex-1">
        <input
          id={inputId}
          type="time"
          step={60}
          value={value}
          onChange={(event) => {
            if (!event.target.value) return;
            onChange(event.target.value);
          }}
          className="h-10 w-full rounded-capsule border border-line bg-transparent px-4 pr-11 text-body font-medium text-fg transition-colors outline-none focus:border-line-focus [&::-webkit-calendar-picker-indicator]:hidden"
        />
        <span className="pointer-events-none absolute inset-y-0 right-4 flex items-center text-fg-muted">
          <Clock3Icon className="size-4" />
        </span>
      </div>
    </div>
  );
}
