import { setMonth, setYear, startOfMonth } from "date-fns";
import * as React from "react";

import { YEAR_PAGE_SIZE } from "./datePickerShared.ts";

export type CalendarView = "days" | "months" | "years";

function initialYearPageStart(date: Date): number {
  const year = date.getFullYear();
  return year - (year % YEAR_PAGE_SIZE);
}

/**
 * Shared panel navigation for date and range pickers: visible month, day/month/year view, and year page start.
 * `reset` aligns to the passed date on open so both pickers behave consistently.
 */
export function useDatePickerView(initialDate?: Date) {
  const [displayMonth, setDisplayMonth] = React.useState(() => initialDate ?? new Date());
  const [view, setView] = React.useState<CalendarView>("days");
  const [yearPageStart, setYearPageStart] = React.useState(() =>
    initialYearPageStart(initialDate ?? new Date()),
  );

  function reset(date: Date = new Date()) {
    setDisplayMonth(date);
    setView("days");
    setYearPageStart(initialYearPageStart(date));
  }

  function handlePrev() {
    if (view === "days") {
      setDisplayMonth((prev) => {
        const next = new Date(prev);
        next.setMonth(next.getMonth() - 1);
        return next;
      });
    } else if (view === "months") {
      setDisplayMonth((prev) => {
        const next = new Date(prev);
        next.setFullYear(next.getFullYear() - 1);
        return next;
      });
    } else {
      setYearPageStart((prev) => prev - YEAR_PAGE_SIZE);
    }
  }

  function handleNext() {
    if (view === "days") {
      setDisplayMonth((prev) => {
        const next = new Date(prev);
        next.setMonth(next.getMonth() + 1);
        return next;
      });
    } else if (view === "months") {
      setDisplayMonth((prev) => {
        const next = new Date(prev);
        next.setFullYear(next.getFullYear() + 1);
        return next;
      });
    } else {
      setYearPageStart((prev) => prev + YEAR_PAGE_SIZE);
    }
  }

  function handleSelectMonth(monthIndex: number) {
    setDisplayMonth((prev) => startOfMonth(setMonth(prev, monthIndex)));
    setView("days");
  }

  function handleSelectYear(year: number) {
    setDisplayMonth((prev) => startOfMonth(setYear(prev, year)));
    setView("months");
  }

  function toggleMonths() {
    setView(view === "months" ? "days" : "months");
  }

  function toggleYears() {
    setView(view === "years" ? "days" : "years");
  }

  return {
    displayMonth,
    setDisplayMonth,
    view,
    yearPageStart,
    reset,
    handlePrev,
    handleNext,
    handleSelectMonth,
    handleSelectYear,
    toggleMonths,
    toggleYears,
  };
}
