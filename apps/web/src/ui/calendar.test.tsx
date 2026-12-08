import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, test, vi } from "vitest";

import { Calendar } from "./calendar.tsx";

const JANUARY_2026 = new Date(2026, 0, 1);

describe("Calendar", () => {
  test("渲染月份网格并点击日期回传 Date", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(<Calendar mode="single" defaultMonth={JANUARY_2026} onSelect={onSelect} />);

    expect(screen.getByRole("grid")).toBeInTheDocument();
    await user.click(screen.getByText("15"));

    expect(onSelect).toHaveBeenCalledTimes(1);
    const selected = onSelect.mock.calls[0]?.[0] as Date | undefined;
    expect(selected?.getFullYear()).toBe(2026);
    expect(selected?.getMonth()).toBe(0);
    expect(selected?.getDate()).toBe(15);
  });

  test("禁用日期不可点击", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(
      <Calendar
        mode="single"
        defaultMonth={JANUARY_2026}
        disabled={new Date(2026, 0, 15)}
        onSelect={onSelect}
      />,
    );

    const disabledDay = screen.getByText("15").closest("button");
    expect(disabledDay).toBeDisabled();
    if (disabledDay) await user.click(disabledDay);
    expect(onSelect).not.toHaveBeenCalled();
  });

  test("下一月按钮推进可见月份", async () => {
    const user = userEvent.setup();
    render(<Calendar mode="single" defaultMonth={JANUARY_2026} />);

    expect(screen.getByText("January 2026")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /next month/i }));
    expect(screen.getByText("February 2026")).toBeInTheDocument();
  });
});
