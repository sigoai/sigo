import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, test, vi } from "vitest";

import { Slider } from "./slider.tsx";

describe("Slider", () => {
  test("键盘方向键调整值并回传", async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();
    render(
      <Slider
        defaultValue={[50]}
        max={100}
        step={1}
        thumbAriaLabel="Scale"
        onValueChange={onValueChange}
      />,
    );

    const thumb = screen.getByRole("slider", { name: "Scale" });
    thumb.focus();
    await user.keyboard("{ArrowRight}");

    expect(onValueChange).toHaveBeenCalled();
    expect(thumb).toHaveAttribute("aria-valuenow", "51");
  });

  test("禁用态不可调整", async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();
    render(
      <Slider defaultValue={[50]} disabled thumbAriaLabel="Scale" onValueChange={onValueChange} />,
    );

    const thumb = screen.getByRole("slider", { name: "Scale" });
    expect(thumb).toHaveAttribute("data-disabled");
    thumb.focus();
    await user.keyboard("{ArrowRight}");
    expect(onValueChange).not.toHaveBeenCalled();
  });

  test("值后缀进入拇指展示属性", () => {
    render(<Slider value={[20]} valueSuffix="%" thumbAriaLabel="Range" onValueChange={() => {}} />);
    expect(screen.getByRole("slider", { name: "Range" })).toHaveAttribute(
      "data-slider-value",
      "20%",
    );
  });
});
