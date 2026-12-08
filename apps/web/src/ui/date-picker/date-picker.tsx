import { format, type Locale } from "date-fns";
import { CalendarIcon, XIcon } from "lucide-react";
import { Popover as PopoverPrimitive } from "radix-ui";
import * as React from "react";
import type { DateRange } from "react-day-picker";

import { Button } from "../button.tsx";
import { Calendar } from "../calendar.tsx";
import { cn } from "../lib/utils.ts";
import { DatePickerFooter, DatePickerTimeField } from "./datePickerActions.tsx";
import {
  DatePickerDayButton,
  DatePickerPanel,
  MonthGrid,
  YearGrid,
} from "./datePickerCalendar.tsx";
import {
  applyTimeToDate,
  buildDisabledMatcher,
  buildMonthLabels,
  darkCalendarClassNames,
  formatTimeValue,
  handleKeyboardActivation,
  POPOVER_CONTENT_CLASS,
} from "./datePickerShared.ts";
import type { ShortcutItem } from "./datePickerShared.ts";
import { useDatePickerView } from "./useDatePickerView.ts";

export interface DatePickerProps {
  value?: Date | undefined;
  onChange?: (date: Date | undefined) => void;
  onClear?: () => void;
  placeholder?: string;
  displayFormat?: string;
  disabled?: boolean;
  minDate?: Date;
  maxDate?: Date;
  className?: string;
  triggerClassName?: string;
  shortcuts?: ShortcutItem[];
  showFooter?: boolean;
  cancelLabel?: string;
  confirmLabel?: string;
  startWeekOn?: 0 | 1 | 2 | 3 | 4 | 5 | 6;
  showTime?: boolean;
  timeLabel?: string;
  locale?: Locale;
}

function DatePicker({
  value,
  onChange,
  onClear,
  placeholder = "Pick a date",
  displayFormat,
  disabled = false,
  minDate,
  maxDate,
  className,
  triggerClassName,
  shortcuts,
  showFooter = false,
  cancelLabel = "Cancel",
  confirmLabel = "Confirm",
  startWeekOn,
  showTime = false,
  timeLabel = "Time",
  locale,
}: DatePickerProps) {
  const monthLabels = buildMonthLabels(locale);
  const [open, setOpen] = React.useState(false);
  const [pendingDate, setPendingDate] = React.useState<Date | undefined>(value);
  const [timeValue, setTimeValue] = React.useState(() => formatTimeValue(value));
  const nav = useDatePickerView(value);
  const disabledMatcher = buildDisabledMatcher(minDate, maxDate);
  const resolvedDisplayFormat = displayFormat ?? (showTime ? "PPP HH:mm" : "PPP");
  const formatOptions = locale ? { locale } : {};

  function handleOpenChange(next: boolean) {
    if (next) {
      setPendingDate(value);
      const date = value ?? new Date();
      nav.reset(date);
      setTimeValue(formatTimeValue(date));
    }
    setOpen(next);
  }

  function handleConfirm() {
    onChange?.(pendingDate);
    setOpen(false);
  }

  function handleCancel() {
    setPendingDate(value);
    setOpen(false);
  }

  function handleShortcutSelect(range: DateRange) {
    const date = range.from ? applyTimeToDate(range.from, timeValue) : undefined;
    if (showFooter) {
      setPendingDate(date);
      if (date) nav.setDisplayMonth(date);
    } else {
      onChange?.(date);
      if (!showTime) {
        setOpen(false);
      }
    }
  }

  function handleTimeChange(nextTime: string) {
    setTimeValue(nextTime);

    if (showFooter) {
      setPendingDate((prev) => (prev ? applyTimeToDate(prev, nextTime) : prev));
      return;
    }

    if (value) {
      onChange?.(applyTimeToDate(value, nextTime));
    }
  }

  function handleSelectDate(date: Date | undefined) {
    const nextDate = date ? applyTimeToDate(date, timeValue) : undefined;
    if (showFooter) {
      setPendingDate(nextDate);
    } else {
      onChange?.(nextDate);
      if (!showTime) {
        setOpen(false);
      }
    }
  }

  const selectedDate = showFooter ? pendingDate : value;

  const triggerButton = (
    <Button
      type="button"
      disabled={disabled}
      variant="outline"
      size="large"
      className={cn(
        "w-full justify-start gap-2 border-line-input px-3 py-[9px] text-body font-medium",
        value ? "text-fg" : "text-fg-muted",
        triggerClassName,
      )}
    >
      <CalendarIcon className="size-5 shrink-0" />
      {value ? (
        <>
          <span className="flex-1 truncate text-left">
            {format(value, resolvedDisplayFormat, formatOptions)}
          </span>
          {onClear && (
            <span
              role="button"
              tabIndex={0}
              aria-label="Clear date"
              onClick={(e) => {
                e.stopPropagation();
                onClear();
              }}
              onKeyDown={(event) => handleKeyboardActivation(event, onClear)}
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
          data-slot="date-picker-content"
          align="start"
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
                  confirmDisabled={!pendingDate}
                  cancelLabel={cancelLabel}
                  confirmLabel={confirmLabel}
                />
              ) : undefined
            }
          >
            {nav.view === "days" && (
              <Calendar
                mode="single"
                month={nav.displayMonth}
                onMonthChange={nav.setDisplayMonth}
                selected={selectedDate}
                onSelect={handleSelectDate}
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
            {showTime && (
              <DatePickerTimeField
                value={timeValue}
                onChange={handleTimeChange}
                label={timeLabel}
              />
            )}
          </DatePickerPanel>
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}

export { DatePicker };
