import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "./empty.tsx";

describe("Empty", () => {
  it("标题、说明与动作组成一个居中空态", () => {
    render(
      <Empty>
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <svg data-testid="mark" />
          </EmptyMedia>
          <EmptyTitle>No terminals</EmptyTitle>
          <EmptyDescription>Start a core to see terminals here.</EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <button type="button">Refresh</button>
        </EmptyContent>
      </Empty>,
    );

    expect(screen.getByText("No terminals")).toBeInTheDocument();
    expect(screen.getByText("Start a core to see terminals here.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Refresh" })).toBeInTheDocument();
    expect(screen.getByTestId("mark")).toBeInTheDocument();
  });

  it("媒体默认为透明，icon 变体给圆底", () => {
    const { container, rerender } = render(<EmptyMedia data-testid="media" />);
    expect(container.querySelector("[data-slot=empty-icon]")?.getAttribute("data-variant")).toBe(
      "default",
    );
    rerender(<EmptyMedia data-testid="media" variant="icon" />);
    expect(container.querySelector("[data-slot=empty-icon]")?.getAttribute("data-variant")).toBe(
      "icon",
    );
  });
});
