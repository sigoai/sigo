import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { Progress } from "./progress.tsx";

describe("Progress", () => {
  it("暴露可访问进度值并移动指示条", () => {
    const { container } = render(<Progress value={40} aria-label="Sync" />);

    expect(screen.getByRole("progressbar", { name: "Sync" })).toHaveAttribute(
      "aria-valuenow",
      "40",
    );
    const indicator = container.querySelector<HTMLElement>("[data-slot=progress-indicator]");
    expect(indicator?.style.transform).toBe("translateX(-60%)");
  });

  it("未给值时按 0 显示", () => {
    const { container } = render(<Progress aria-label="Sync" />);
    const indicator = container.querySelector<HTMLElement>("[data-slot=progress-indicator]");
    expect(indicator?.style.transform).toBe("translateX(-100%)");
  });
});
