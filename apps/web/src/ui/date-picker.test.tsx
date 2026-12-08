import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, test, vi } from "vitest";

import { DatePicker, DatePickerShortcuts, DateRangePicker } from "./date-picker/index.ts";

const JANUARY_15 = new Date(2026, 0, 15);

describe("DatePicker", () => {
  test("打开面板、选择日期并回传 Date", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<DatePicker value={JANUARY_15} onChange={onChange} />);

    await user.click(screen.getByRole("button", { name: /January 15/ }));
    expect(screen.getByRole("grid")).toBeInTheDocument();

    await user.click(screen.getByText("20"));

    expect(onChange).toHaveBeenCalledTimes(1);
    const selected = onChange.mock.calls[0]?.[0] as Date | undefined;
    expect(selected?.getDate()).toBe(20);
    expect(screen.queryByRole("grid")).not.toBeInTheDocument();
  });

  test("清空按钮调用 onClear 且不打开面板", async () => {
    const user = userEvent.setup();
    const onClear = vi.fn();
    render(<DatePicker value={JANUARY_15} onClear={onClear} />);

    await user.click(screen.getByRole("button", { name: "Clear date" }));

    expect(onClear).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("grid")).not.toBeInTheDocument();
  });

  test("禁用态不可打开", async () => {
    const user = userEvent.setup();
    render(<DatePicker value={JANUARY_15} disabled />);

    const trigger = screen.getByRole("button", { name: /January 15/ });
    expect(trigger).toBeDisabled();
    await user.click(trigger);
    expect(screen.queryByRole("grid")).not.toBeInTheDocument();
  });

  test("时间输入有显式 label，不锁死深色配色", async () => {
    const user = userEvent.setup();
    render(<DatePicker value={JANUARY_15} showFooter showTime />);

    await user.click(screen.getByRole("button", { name: /January 15/ }));

    const input = screen.getByLabelText("Time");
    expect(input).toHaveValue("00:00");
    expect(input.className).not.toContain("color-scheme");
  });
});

describe("DatePickerShortcuts", () => {
  test("快捷项回传预设范围", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    const range = { from: new Date(2026, 0, 1), to: new Date(2026, 0, 7) };
    render(
      <DatePickerShortcuts
        shortcuts={[{ label: "Last 7 days", value: range }]}
        onSelect={onSelect}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Last 7 days" }));
    expect(onSelect).toHaveBeenCalledWith(range);
  });
});

describe("DateRangePicker", () => {
  test("确认按钮提交当前范围", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const value = { from: new Date(2026, 0, 1), to: new Date(2026, 0, 5) };
    render(<DateRangePicker value={value} onChange={onChange} />);

    await user.click(screen.getByRole("button", { name: /2026\/01\/01/ }));
    await user.click(screen.getByRole("button", { name: "Confirm" }));

    expect(onChange).toHaveBeenCalledTimes(1);
    const range = onChange.mock.calls[0]?.[0] as typeof value | undefined;
    expect(range?.from?.getDate()).toBe(1);
    expect(range?.to?.getDate()).toBe(5);
  });

  test("清空按钮回传 undefined", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const onClear = vi.fn();
    render(
      <DateRangePicker
        clearable
        value={{ from: new Date(2026, 0, 1), to: new Date(2026, 0, 5) }}
        onChange={onChange}
        onClear={onClear}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Clear date range" }));
    expect(onClear).toHaveBeenCalledTimes(1);
    expect(onChange).not.toHaveBeenCalled();
  });
});
