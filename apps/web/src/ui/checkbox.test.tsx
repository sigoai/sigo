import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, test, vi } from "vitest";

import { Checkbox } from "./checkbox.tsx";
import { Label } from "./label.tsx";

describe("Checkbox", () => {
  test("label 点击切换选中并回传状态", async () => {
    const user = userEvent.setup();
    const onCheckedChange = vi.fn();
    render(
      <div>
        <Checkbox id="accept" onCheckedChange={onCheckedChange} />
        <Label htmlFor="accept">Accept</Label>
      </div>,
    );

    const checkbox = screen.getByRole("checkbox", { name: "Accept" });
    expect(checkbox).not.toBeChecked();
    await user.click(screen.getByText("Accept"));

    expect(onCheckedChange).toHaveBeenCalledWith(true);
    expect(checkbox).toBeChecked();
  });

  test("禁用时不响应点击", async () => {
    const user = userEvent.setup();
    const onCheckedChange = vi.fn();
    render(<Checkbox aria-label="Disabled option" disabled onCheckedChange={onCheckedChange} />);

    await user.click(screen.getByRole("checkbox", { name: "Disabled option" }));

    expect(onCheckedChange).not.toHaveBeenCalled();
  });

  test("支持 indeterminate 语义", () => {
    render(<Checkbox aria-label="Mixed" checked="indeterminate" />);
    expect(screen.getByRole("checkbox", { name: "Mixed" })).toBePartiallyChecked();
  });
});
