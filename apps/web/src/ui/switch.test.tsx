import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, test, vi } from "vitest";

import { Switch } from "./switch.tsx";

describe("Switch", () => {
  test("label 与开关关联，点击切换状态", async () => {
    const user = userEvent.setup();
    const onCheckedChange = vi.fn();
    render(<Switch label="Notifications" onCheckedChange={onCheckedChange} />);

    const control = screen.getByRole("switch", { name: "Notifications" });
    expect(control).toHaveAttribute("data-state", "unchecked");
    await user.click(control);

    expect(onCheckedChange).toHaveBeenCalledWith(true);
    expect(control).toHaveAttribute("data-state", "checked");
  });

  test("描述文字与禁用态", async () => {
    const user = userEvent.setup();
    const onCheckedChange = vi.fn();
    render(
      <Switch
        label="Notifications"
        description="Send a summary when a terminal finishes."
        disabled
        onCheckedChange={onCheckedChange}
      />,
    );

    expect(screen.getByText("Send a summary when a terminal finishes.")).toBeInTheDocument();
    await user.click(screen.getByRole("switch", { name: "Notifications" }));
    expect(onCheckedChange).not.toHaveBeenCalled();
  });

  test("segmented 变体呈现两个选项并保留开关语义", async () => {
    const user = userEvent.setup();
    const onCheckedChange = vi.fn();
    render(
      <Switch variant="segmented" options={["Off", "On"]} onCheckedChange={onCheckedChange} />,
    );

    const control = screen.getByRole("switch");
    expect(control).toHaveTextContent("Off");
    expect(control).toHaveTextContent("On");
    await user.click(control);
    expect(onCheckedChange).toHaveBeenCalledWith(true);
  });
});
