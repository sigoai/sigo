import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, test, vi } from "vitest";

import { Select } from "./select.tsx";

const options = [
  { value: "observe", label: "Observe" },
  { value: "control", label: "Control" },
  { value: "disabled", label: "Unavailable", disabled: true },
];

describe("Select", () => {
  test("打开选项列表并选择值", async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();
    render(
      <Select
        label="Terminal mode"
        placeholder="Choose mode"
        value="observe"
        options={options}
        onValueChange={onValueChange}
      />,
    );

    const trigger = screen.getByRole("combobox", { name: "Terminal mode" });
    expect(trigger).toHaveTextContent("Observe");
    await user.click(trigger);

    const control = screen.getByRole("option", { name: "Control" });
    await user.click(control);

    expect(onValueChange).toHaveBeenCalledWith("control");
  });

  test("禁用选项不可选择", async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();
    render(
      <Select
        label="Terminal mode"
        value="observe"
        options={options}
        onValueChange={onValueChange}
      />,
    );

    await user.click(screen.getByRole("combobox", { name: "Terminal mode" }));
    const unavailable = screen.getByRole("option", { name: "Unavailable" });
    expect(unavailable).toHaveAttribute("data-disabled");
    await user.click(unavailable);
    expect(onValueChange).not.toHaveBeenCalled();
  });

  test("键盘打开并移动选择", async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();
    render(
      <Select
        label="Terminal mode"
        value="observe"
        options={options}
        onValueChange={onValueChange}
      />,
    );

    const trigger = screen.getByRole("combobox", { name: "Terminal mode" });
    trigger.focus();
    await user.keyboard("{Enter}{ArrowDown}{Enter}");

    expect(onValueChange).toHaveBeenCalledWith("control");
  });
});
