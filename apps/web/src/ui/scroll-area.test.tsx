import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { ScrollArea } from "./scroll-area.tsx";

describe("ScrollArea", () => {
  it("在可聚焦 viewport 内渲染内容", () => {
    const { container } = render(
      <ScrollArea aria-label="Log">
        <p>line one</p>
      </ScrollArea>,
    );

    expect(screen.getByText("line one")).toBeInTheDocument();
    const viewport = container.querySelector("[data-slot=scroll-area-viewport]");
    expect(viewport?.textContent).toContain("line one");
    expect(container.querySelector("[data-slot=scroll-area]")).not.toBeNull();
  });
});
