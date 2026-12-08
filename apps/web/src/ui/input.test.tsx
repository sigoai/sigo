import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, test, vi } from "vitest";

import { Input } from "./input.tsx";
import { Label } from "./label.tsx";
import { Textarea } from "./textarea.tsx";

describe("Input", () => {
  test("label 关联输入并触发 onChange", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <div>
        <Label htmlFor="layout-name">Layout name</Label>
        <Input id="layout-name" onChange={onChange} />
      </div>,
    );

    const input = screen.getByLabelText("Layout name");
    await user.type(input, "abc");

    expect(onChange).toHaveBeenCalled();
    expect(input).toHaveValue("abc");
  });

  test("内置 label、hint 与 error 组合，错误优先并接通 aria", () => {
    render(<Input id="key" label="Cloud key" hint="Hidden hint" error="Key is invalid" />);

    const input = screen.getByLabelText("Cloud key");
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(input.getAttribute("aria-describedby")).toBe("key-message");
    expect(screen.getByRole("alert")).toHaveTextContent("Key is invalid");
    expect(screen.queryByText("Hidden hint")).not.toBeInTheDocument();
  });

  test("禁用时不接收输入", async () => {
    const user = userEvent.setup();
    render(<Input aria-label="Disabled input" disabled defaultValue="fixed" />);

    const input = screen.getByLabelText("Disabled input");
    expect(input).toBeDisabled();
    await user.type(input, "x");
    expect(input).toHaveValue("fixed");
  });

  test("左侧图标与后缀不影响可访问名", () => {
    render(<Input aria-label="Search" leftIcon={<span>icon</span>} suffix={<span>⌘</span>} />);
    expect(screen.getByLabelText("Search")).toBeInTheDocument();
  });
});

describe("Textarea", () => {
  test("保留 label 关联和多行输入", async () => {
    const user = userEvent.setup();
    render(
      <div>
        <Label htmlFor="reply">Reply draft</Label>
        <Textarea id="reply" />
      </div>,
    );

    const textarea = screen.getByLabelText("Reply draft");
    await user.type(textarea, "line one\nline two");
    expect(textarea).toHaveValue("line one\nline two");
  });
});
