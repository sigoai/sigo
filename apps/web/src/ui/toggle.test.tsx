import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, test, vi } from "vitest";

import { Toggle } from "./toggle.tsx";

describe("Toggle", () => {
  test("点击切换 aria-pressed", async () => {
    const user = userEvent.setup();
    const onCheckedChange = vi.fn();
    render(<Toggle label="Bold" onCheckedChange={onCheckedChange} />);

    const button = screen.getByRole("button", { name: "Bold" });
    expect(button).toHaveAttribute("aria-pressed", "false");
    await user.click(button);

    expect(onCheckedChange).toHaveBeenCalledWith(true);
    expect(button).toHaveAttribute("aria-pressed", "true");
  });

  test("受控选中态", () => {
    render(<Toggle label="Bold" checked />);
    expect(screen.getByRole("button", { name: "Bold" })).toHaveAttribute("aria-pressed", "true");
  });

  test("禁用时不触发回调", async () => {
    const user = userEvent.setup();
    const onCheckedChange = vi.fn();
    render(<Toggle label="Bold" disabled onCheckedChange={onCheckedChange} />);

    await user.click(screen.getByRole("button", { name: "Bold" }));
    expect(onCheckedChange).not.toHaveBeenCalled();
  });
});
