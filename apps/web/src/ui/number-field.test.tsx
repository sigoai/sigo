import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, test, vi } from "vitest";

import { rejectEdit } from "./lib/number-input.ts";
import { NumberField } from "./number-field.tsx";

describe("NumberField", () => {
  test("否决非法编辑时保留受控值并关联可访问错误", () => {
    const onChange = vi.fn((next: string) =>
      next.length <= 6 ? undefined : rejectEdit("Supports up to 4 decimals"),
    );
    render(<NumberField label="Size" value="0.1234" onChange={onChange} />);

    const input = screen.getByRole("textbox", { name: "Size" });
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "0.12345" } });

    expect((input as HTMLInputElement).value).toBe("0.1234");
    expect(input).toHaveAttribute("aria-invalid", "true");
    const error = screen.getByRole("alert");
    expect(error).toHaveTextContent("Supports up to 4 decimals");
    expect(input.getAttribute("aria-describedby")).toBe(error.id);
  });

  test("无文案的否决只进读屏兜底", () => {
    render(<NumberField label="Size" value="1" onChange={() => rejectEdit()} />);

    const input = screen.getByRole("textbox", { name: "Size" });
    fireEvent.change(input, { target: { value: "12" } });

    expect(input).not.toHaveAttribute("aria-invalid");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Invalid value");
  });

  test("外部错误直接呈现", () => {
    render(<NumberField label="Price" value="12" onChange={vi.fn()} error="Invalid price" />);
    expect(screen.getByRole("textbox", { name: "Price" })).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByRole("alert")).toHaveTextContent("Invalid price");
  });

  test("清除按钮把值置为空", () => {
    const onChange = vi.fn();
    render(<NumberField label="Size" value="1.5" onChange={onChange} />);

    fireEvent.mouseDown(screen.getByRole("button", { name: "Clear" }));
    expect(onChange).toHaveBeenCalledWith("");
  });

  test("禁用时不可编辑", () => {
    render(<NumberField label="Size" value="1" onChange={vi.fn()} disabled />);
    expect(screen.getByRole("textbox", { name: "Size" })).toBeDisabled();
  });

  test("strict-decimal 规范前导零", () => {
    const onChange = vi.fn();
    render(<NumberField label="Size" value="" onChange={onChange} parse="strict-decimal" />);

    fireEvent.change(screen.getByRole("textbox", { name: "Size" }), {
      target: { value: "00.5" },
    });

    expect(onChange).toHaveBeenCalledWith("0.5");
  });

  test("受控组件逐键输入保留合法中间态", () => {
    function Controlled() {
      const [value, setValue] = useState("");
      return <NumberField label="Size" value={value} onChange={setValue} />;
    }
    render(<Controlled />);
    const input = screen.getByRole<HTMLInputElement>("textbox", { name: "Size" });

    fireEvent.change(input, { target: { value: "1" } });
    fireEvent.change(input, { target: { value: "1." } });
    fireEvent.change(input, { target: { value: "1.5" } });

    expect(input.value).toBe("1.5");
  });
});
