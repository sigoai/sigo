import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, test, vi } from "vitest";

import { RatioSlider } from "./ratio-slider.tsx";

describe("RatioSlider", () => {
  test("钳制到 0–100 并回传拖动值", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<RatioSlider value={140} onChange={onChange} />);

    const slider = screen.getByRole("slider", { name: "Percentage" });
    expect(slider).toHaveAttribute("aria-valuenow", "100");
    expect(slider).toHaveAttribute("data-slider-value", "100%");

    await user.click(slider);
    await user.keyboard("{ArrowLeft}");
    expect(onChange).toHaveBeenCalledWith(99);
  });

  test("禁用态不响应键盘", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<RatioSlider value={50} onChange={onChange} disabled />);

    const slider = screen.getByRole("slider", { name: "Percentage" });
    slider.focus();
    await user.keyboard("{ArrowRight}");

    expect(onChange).not.toHaveBeenCalled();
  });
});
