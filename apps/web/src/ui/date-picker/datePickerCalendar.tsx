import { format, type Locale } from "date-fns";
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import * as React from "react";
import type { DateRange, DayButton } from "react-day-picker";

import { Button } from "../button.tsx";
import { cn } from "../lib/utils.ts";
import { DatePickerShortcuts } from "./datePickerActions.tsx";
import { buildMonthLabels, YEAR_PAGE_SIZE } from "./datePickerShared.ts";
import type { ShortcutItem } from "./datePickerShared.ts";
import type { CalendarView } from "./useDatePickerView.ts";

/**
 * Date cells are not generic buttons: selected / range-middle / today / disabled states are driven by
 * react-day-picker modifiers, so keep a native `<button>` to forward all DayButton props and ref cleanly.
 */
export function DatePickerDayButton({
  className,
  day,
  modifiers,
  ...props
}: React.ComponentProps<typeof DayButton>) {
  const ref = React.useRef<HTMLButtonElement>(null);
  const isFocused = modifiers["focused"];
  React.useEffect(() => {
    if (isFocused) ref.current?.focus();
  }, [isFocused]);

  const isRangeStart = modifiers["range_start"];
  const isRangeEnd = modifiers["range_end"];
  const isRangeMiddle = modifiers["range_middle"];
  const isSelectedSingle = modifiers["selected"] && !isRangeStart && !isRangeEnd && !isRangeMiddle;
  const isTodayOnly =
    modifiers["today"] && !isRangeStart && !isRangeEnd && !isRangeMiddle && !isSelectedSingle;

  return (
    <button
      ref={ref}
      type="button"
      data-day={day.date.toLocaleDateString("en-US")}
      className={cn(
        "relative z-10 flex size-10 cursor-pointer items-center justify-center rounded-capsule text-body font-normal text-fg transition-colors outline-none",
        isTodayOnly && "bg-fill-strong",
        !(isSelectedSingle || isRangeStart || isRangeEnd) && "hover:bg-fill-strong hover:text-fg",
        (isSelectedSingle || isRangeStart || isRangeEnd) && "bg-fg font-medium text-surface-canvas",
        isRangeMiddle && "bg-transparent font-medium text-fg",
        className,
      )}
      {...props}
    />
  );
}

interface MonthGridProps {
  year: number;
  currentMonth?: number;
  onSelect: (month: number) => void;
  isMobile?: boolean;
  labels?: string[];
}

export function MonthGrid({ year, currentMonth, onSelect, isMobile, labels }: MonthGridProps) {
  const resolvedLabels = labels ?? buildMonthLabels();
  return (
    <div
      className={cn(
        "flex w-[280px] flex-col",
        isMobile ? "min-h-[306px] gap-2" : "min-h-[285px] gap-1",
      )}
    >
      {[0, 1, 2, 3].map((row) => (
        <div key={row} className="flex">
          {[0, 1, 2].map((col) => {
            const monthIndex = row * 3 + col;
            const isActive = currentMonth === monthIndex;
            return (
              <Button
                key={monthIndex}
                type="button"
                variant="ghost"
                size="regular"
                onClick={() => onSelect(monthIndex)}
                aria-label={`${resolvedLabels[monthIndex]} ${year}`}
                className={cn(
                  "h-auto flex-1 rounded-capsule px-0 py-1.5 text-body font-medium",
                  isActive
                    ? "bg-fill-strong text-fg hover:bg-fill-strong"
                    : "text-fg hover:bg-fill-strong",
                )}
              >
                {resolvedLabels[monthIndex]}
              </Button>
            );
          })}
        </div>
      ))}
    </div>
  );
}

interface YearGridProps {
  startYear: number;
  currentYear?: number;
  onSelect: (year: number) => void;
  isMobile?: boolean;
}

export function YearGrid({ startYear, currentYear, onSelect, isMobile }: YearGridProps) {
  return (
    <div
      className={cn(
        "flex w-[280px] flex-col",
        isMobile ? "min-h-[306px] gap-2" : "min-h-[285px] gap-1",
      )}
    >
      {[0, 1, 2, 3, 4, 5].map((row) => (
        <div key={row} className="flex">
          {[0, 1, 2].map((col) => {
            const year = startYear + row * 3 + col;
            const isActive = currentYear === year;
            return (
              <Button
                key={year}
                type="button"
                variant="ghost"
                size="regular"
                onClick={() => onSelect(year)}
                aria-current={isActive ? "date" : undefined}
                className={cn(
                  "h-auto flex-1 rounded-capsule px-0 py-1.5 text-body font-medium",
                  isActive
                    ? "bg-fill-strong text-fg hover:bg-fill-strong"
                    : "text-fg-muted hover:bg-fill-strong hover:text-fg",
                )}
              >
                {year}
              </Button>
            );
          })}
        </div>
      ))}
    </div>
  );
}

interface DatePickerCalendarHeaderProps {
  displayMonth: Date;
  view: CalendarView;
  yearPageStart: number;
  onPrev: () => void;
  onNext: () => void;
  onClickMonth: () => void;
  onClickYear: () => void;
  locale?: Locale | undefined;
}

export function DatePickerCalendarHeader({
  displayMonth,
  view,
  yearPageStart,
  onPrev,
  onNext,
  onClickMonth,
  onClickYear,
  locale,
}: DatePickerCalendarHeaderProps) {
  const yearPageEnd = yearPageStart + YEAR_PAGE_SIZE - 1;
  const formatOptions = locale ? { locale } : {};

  return (
    <div className="flex h-[34px] w-[280px] items-center justify-between">
      <Button
        type="button"
        variant="ghost"
        size="regular"
        iconOnly
        aria-label="Previous month"
        onClick={onPrev}
        className="size-[34px] rounded-capsule"
      >
        <ChevronLeftIcon className="size-5" />
      </Button>

      <div className="flex items-center gap-2">
        {view === "years" ? (
          <span className="text-body font-medium text-fg">
            {yearPageStart} – {yearPageEnd}
          </span>
        ) : view === "months" ? (
          <Button
            type="button"
            variant="ghost"
            size="regular"
            onClick={onClickYear}
            className="rounded-capsule px-2 py-1.5 text-body font-medium"
          >
            {format(displayMonth, "yyyy", formatOptions)}
          </Button>
        ) : (
          <>
            <Button
              type="button"
              variant="ghost"
              size="regular"
              onClick={onClickMonth}
              className="rounded-capsule px-2 py-1.5 text-body font-medium"
            >
              {format(displayMonth, "MMMM", formatOptions)}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="regular"
              onClick={onClickYear}
              className="rounded-capsule px-2 py-1.5 text-body font-medium"
            >
              {format(displayMonth, "yyyy", formatOptions)}
            </Button>
          </>
        )}
      </div>

      <Button
        type="button"
        variant="ghost"
        size="regular"
        iconOnly
        aria-label="Next month"
        onClick={onNext}
        className="size-[34px] rounded-capsule"
      >
        <ChevronRightIcon className="size-5" />
      </Button>
    </div>
  );
}

interface DatePickerPanelProps {
  shortcuts?: ShortcutItem[] | undefined;
  displayMonth: Date;
  view: CalendarView;
  yearPageStart: number;
  onPrev: () => void;
  onNext: () => void;
  onClickMonth: () => void;
  onClickYear: () => void;
  onSelectShortcut: (range: DateRange) => void;
  children: React.ReactNode;
  footer?: React.ReactNode | undefined;
  locale?: Locale | undefined;
}

export function DatePickerPanel({
  shortcuts,
  displayMonth,
  view,
  yearPageStart,
  onPrev,
  onNext,
  onClickMonth,
  onClickYear,
  onSelectShortcut,
  children,
  footer,
  locale,
}: DatePickerPanelProps) {
  return (
    <>
      <div className="flex">
        {shortcuts && shortcuts.length > 0 && (
          <DatePickerShortcuts shortcuts={shortcuts} onSelect={onSelectShortcut} />
        )}
        <div className="flex flex-col gap-3 px-6 py-5">
          <DatePickerCalendarHeader
            displayMonth={displayMonth}
            view={view}
            yearPageStart={yearPageStart}
            onPrev={onPrev}
            onNext={onNext}
            onClickMonth={onClickMonth}
            onClickYear={onClickYear}
            locale={locale}
          />
          {children}
        </div>
      </div>
      {footer}
    </>
  );
}
