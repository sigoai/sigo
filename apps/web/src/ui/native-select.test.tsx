import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, test, vi } from "vitest";

import { Label } from "./label.tsx";
import { NativeSelect, NativeSelectOptGroup, NativeSelectOption } from "./native-select.tsx";

describe("NativeSelect", () => {
  test("label 关联原生 select 并回传选中值", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <div>
        <Label htmlFor="font-size">Font size</Label>
        <NativeSelect id="font-size" defaultValue="14" onChange={onChange}>
          <NativeSelectOption value="12">12 px</NativeSelectOption>
          <NativeSelectOption value="14">14 px</NativeSelectOption>
          <NativeSelectOption value="22">22 px</NativeSelectOption>
        </NativeSelect>
      </div>,
    );

    const select = screen.getByRole("combobox", { name: "Font size" });
    expect(select).toHaveValue("14");
    await user.selectOptions(select, "22");

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(select).toHaveValue("22");
  });

  test("支持 optgroup 且保留禁用态", () => {
    render(
      <NativeSelect aria-label="Terminal" disabled>
        <NativeSelectOptGroup label="Live">
          <NativeSelectOption value="t1">t1</NativeSelectOption>
        </NativeSelectOptGroup>
      </NativeSelect>,
    );

    const select = screen.getByRole("combobox", { name: "Terminal" });
    expect(select).toBeDisabled();
    expect(screen.getByRole("group", { name: "Live" })).toBeInTheDocument();
  });
});
