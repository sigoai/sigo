import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, test, vi } from "vitest";

import { Label } from "./label.tsx";
import { RadioGroup, RadioGroupItem, RadioGroupRow } from "./radio-group.tsx";

describe("RadioGroup", () => {
  test("点击选项切换选中并回传值", async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();
    render(
      <RadioGroup defaultValue="observe" onValueChange={onValueChange}>
        <div className="flex items-center gap-2">
          <RadioGroupItem value="observe" id="observe" />
          <Label htmlFor="observe">Observe</Label>
        </div>
        <div className="flex items-center gap-2">
          <RadioGroupItem value="control" id="control" />
          <Label htmlFor="control">Control</Label>
        </div>
      </RadioGroup>,
    );

    await user.click(screen.getByLabelText("Control"));

    expect(onValueChange).toHaveBeenCalledWith("control");
    expect(screen.getByRole("radio", { name: "Control" })).toBeChecked();
  });

  test("方向键在选项间移动并选中", async () => {
    const user = userEvent.setup();
    render(
      <RadioGroup defaultValue="a" aria-label="Mode">
        <RadioGroupRow value="a">Alpha</RadioGroupRow>
        <RadioGroupRow value="b">Beta</RadioGroupRow>
      </RadioGroup>,
    );

    const alpha = screen.getByRole("radio", { name: "Alpha" });
    alpha.focus();
    await user.keyboard("{ArrowDown}");
    expect(screen.getByRole("radio", { name: "Beta" })).toHaveFocus();

    await user.keyboard(" ");
    expect(screen.getByRole("radio", { name: "Beta" })).toBeChecked();
  });

  test("禁用项不可选", async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();
    render(
      <RadioGroup onValueChange={onValueChange} aria-label="Mode">
        <RadioGroupRow value="a" disabled>
          Alpha
        </RadioGroupRow>
      </RadioGroup>,
    );

    await user.click(screen.getByRole("radio", { name: "Alpha" }));
    expect(onValueChange).not.toHaveBeenCalled();
  });
});
