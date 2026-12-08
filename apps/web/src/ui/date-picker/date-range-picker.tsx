import { format, type Locale } from "date-fns";
import { CalendarIcon, XIcon } from "lucide-react";
import { Popover as PopoverPrimitive } from "radix-ui";
import * as React from "react";
import type { DateRange } from "react-day-picker";

import { Button } from "../button.tsx";
import { Calendar } from "../calendar.tsx";
import { cn } from "../lib/utils.ts";
import { DatePickerFooter } from "./datePickerActions.tsx";
import {
  DatePickerDayButton,
  DatePickerPanel,
  MonthGrid,
  YearGrid,
} from "./datePickerCalendar.tsx";
import {
  buildDisabledMatcher,
  buildMonthLabels,
  darkCalendarClassNames,
  handleKeyboardActivation,
  POPOVER_CONTENT_CLASS,
} from "./datePickerShared.ts";
import type { ShortcutItem } from "./datePickerShared.ts";
import { useDatePickerView } from "./useDatePickerView.ts";

export interface DateRangePickerProps {
  value?: DateRange | undefined;
  onChange?: (range: DateRange | undefined) => void;
  onClear?: () => void;
  clearable?: boolean;
  placeholder?: string;
  displayFormat?: string;
  separator?: string;
  disabled?: boolean;
  minDate?: Date;
  maxDate?: Date;
  numberOfMonths?: number;
  className?: string;
  triggerClassName?: string;
  shortcuts?: ShortcutItem[];
  showFooter?: boolean;
  cancelLabel?: string;
  confirmLabel?: string;
  startWeekOn?: 0 | 1 | 2 | 3 | 4 | 5 | 6;
  locale?: Locale;
  side?: "top" | "right" | "bottom" | "left";
}

function DateRangePicker({
  value,
  onChange,
  onClear,
  clearable = false,
  placeholder = "Pick a date range",
  displayFormat = "yyyy/MM/dd",
  separator = "~",
  disabled = false,
  minDate,
  maxDate,
  numberOfMonths = 1,
  className,
  triggerClassName,
  shortcuts,
  showFooter = true,
  cancelLabel = "Cancel",
  confirmLabel = "Confirm",
  startWeekOn,
  locale,
  side = "bottom",
}: DateRangePickerProps) {
  const monthLabels = buildMonthLabels(locale);
  const [open, setOpen] = React.useState(false);
  const [pendingRange, setPendingRange] = React.useState<DateRange | undefined>(value);
  const nav = useDatePickerView(value?.from);
  const disabledMatcher = buildDisabledMatcher(minDate, maxDate);
  const formatOptions = locale ? { locale } : {};
  const shouldShowClear = clearable && value?.from !== undefined;

  function handleOpenChange(next: boolean) {
    if (next) {
      setPendingRange(value);
      nav.reset(value?.from ?? new Date());
    }
    setOpen(next);
  }

  function handleConfirm() {
    onChange?.(pendingRange);
    setOpen(false);
  }

  function handleCancel() {
    setPendingRange(value);
    setOpen(false);
  }

  function handleShortcutSelect(range: DateRange) {
    if (showFooter) {
      setPendingRange(range);
      if (range.from) nav.setDisplayMonth(range.from);
    } else {
      onChange?.(range);
    }
  }

  function handleSelectRange(nextRange: DateRange | undefined) {
    if (showFooter) {
      setPendingRange(nextRange);
    } else {
      onChange?.(nextRange);
    }
  }

  function handleClear() {
    if (onClear) {
      onClear();
      return;
    }
    onChange?.(undefined);
  }

  const selectedRange = showFooter ? pendingRange : value;

  const triggerButton = (
    <Button
      type="button"
      disabled={disabled}
      variant="outline"
      size="large"
      className={cn(
        "w-full justify-start gap-2 border-line-input px-3 py-[9px] text-body font-medium",
        value?.from ? "text-fg" : "text-fg-muted",
        triggerClassName,
      )}
    >
      <CalendarIcon className="size-5 shrink-0" />
      {value?.from ? (
        <>
          <span className="flex-1 truncate text-left">
            {format(value.from, displayFormat, formatOptions)}
            {value.to && ` ${separator} ${format(value.to, displayFormat, formatOptions)}`}
          </span>
          {shouldShowClear && (
            <span
              role="button"
              tabIndex={0}
              aria-label="Clear date range"
              onClick={(e) => {
                e.stopPropagation();
                handleClear();
              }}
              onKeyDown={(event) => handleKeyboardActivation(event, handleClear)}
              className="flex size-5 shrink-0 items-center justify-center rounded-capsule bg-fg text-surface-canvas"
            >
              <XIcon className="size-3" />
            </span>
          )}
        </>
      ) : (
        <span className="flex-1 truncate text-left">{placeholder}</span>
      )}
    </Button>
  );

  return (
    <PopoverPrimitive.Root open={open} onOpenChange={handleOpenChange}>
      <PopoverPrimitive.Trigger asChild>{triggerButton}</PopoverPrimitive.Trigger>
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          data-slot="date-range-picker-content"
          align="start"
          side={side}
          sideOffset={4}
          className={cn(POPOVER_CONTENT_CLASS, "w-auto border-none p-0 shadow-lg", className)}
        >
          <DatePickerPanel
            shortcuts={shortcuts}
            displayMonth={nav.displayMonth}
            view={nav.view}
            yearPageStart={nav.yearPageStart}
            onPrev={nav.handlePrev}
            onNext={nav.handleNext}
            onClickMonth={nav.toggleMonths}
            onClickYear={nav.toggleYears}
            onSelectShortcut={handleShortcutSelect}
            locale={locale}
            footer={
              showFooter ? (
                <DatePickerFooter
                  onCancel={handleCancel}
                  onConfirm={handleConfirm}
                  confirmDisabled={!pendingRange?.from || !pendingRange?.to}
                  cancelLabel={cancelLabel}
                  confirmLabel={confirmLabel}
                />
              ) : undefined
            }
          >
            {nav.view === "days" && (
              <Calendar
                mode="range"
                month={nav.displayMonth}
                onMonthChange={nav.setDisplayMonth}
                selected={selectedRange}
                onSelect={handleSelectRange}
                numberOfMonths={numberOfMonths}
                weekStartsOn={startWeekOn}
                locale={locale}
                disabled={disabledMatcher}
                classNames={darkCalendarClassNames}
                className="bg-transparent p-0 [--cell-size:40px]"
                components={{ DayButton: DatePickerDayButton }}
              />
            )}
            {nav.view === "months" && (
              <MonthGrid
                year={nav.displayMonth.getFullYear()}
                currentMonth={nav.displayMonth.getMonth()}
                onSelect={nav.handleSelectMonth}
                labels={monthLabels}
              />
            )}
            {nav.view === "years" && (
              <YearGrid
                startYear={nav.yearPageStart}
                currentYear={nav.displayMonth.getFullYear()}
                onSelect={nav.handleSelectYear}
              />
            )}
          </DatePickerPanel>
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}

export { DateRangePicker };
